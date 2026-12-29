#!/usr/bin/env python3
"""
Pure-Python Per-Channel Symmetric INT8 Post-Training Quantizer for Model2Vec ONNX models.
Quantizes the FP32 `embeddings` initializer ([vocab_size, dim]) to INT8 along axis=1 (per embedding dimension)
and inserts a standard ONNX opset-14 DequantizeLinear(axis=1) node after Gather.

Using per-channel (`scale` shape [dim], `axis=1`) rather than scalar per-tensor scale:
1. Improves embedding reconstruction precision across PCA dimensions.
2. Avoids an upstream ONNX Runtime Web JSEP WebGPU WGSL `vec4` double-division indexing bug
   that occurs when `DequantizeLinear` uses scalar per-layer scale on packed INT8 tensors.
"""

import os
import struct
import sys


def read_varint(buf: bytes, pos: int):
    res = 0
    shift = 0
    while True:
        b = buf[pos]
        pos += 1
        res |= (b & 0x7F) << shift
        if not (b & 0x80):
            return res, pos
        shift += 7


def encode_varint(val: int) -> bytes:
    out = bytearray()
    while True:
        b = val & 0x7F
        val >>= 7
        if val:
            out.append(b | 0x80)
        else:
            out.append(b)
            break
    return bytes(out)


def encode_field(fn: int, wt: int, val) -> bytes:
    tag = encode_varint((fn << 3) | wt)
    if wt == 0:
        return tag + encode_varint(val)
    if wt == 2:
        return tag + encode_varint(len(val)) + val
    if wt in (1, 5):
        return tag + val
    raise ValueError(f"Unsupported wire type: {wt}")


def parse_msg(buf: bytes):
    pos = 0
    fields = []
    while pos < len(buf):
        tag, pos = read_varint(buf, pos)
        fn = tag >> 3
        wt = tag & 7
        if wt == 0:
            val, pos = read_varint(buf, pos)
        elif wt == 1:
            val = buf[pos : pos + 8]
            pos += 8
        elif wt == 2:
            ln, pos = read_varint(buf, pos)
            val = buf[pos : pos + ln]
            pos += ln
        elif wt == 5:
            val = buf[pos : pos + 4]
            pos += 4
        else:
            raise ValueError(f"Unsupported wire type: {wt}")
        fields.append((fn, wt, val))
    return fields


def encode_msg(fields) -> bytes:
    return b"".join(encode_field(fn, wt, val) for fn, wt, val in fields)


def make_tensor_proto(name: str, dims: list[int], data_type: int, raw_data: bytes) -> bytes:
    fields = []
    for d in dims:
        fields.append((1, 0, d))  # dims
    fields.append((2, 0, data_type))  # data_type (1=FLOAT, 3=INT8)
    fields.append((8, 2, name.encode("utf-8")))  # name
    fields.append((9, 2, raw_data))  # raw_data
    return encode_msg(fields)


def make_int_attr_proto(name: str, value: int) -> bytes:
    # AttributeProto: field 1 = name (bytes), field 3 = i (int64), field 20 = type (2 = INT)
    return encode_msg([
        (1, 2, name.encode("utf-8")),
        (3, 0, value),
        (20, 0, 2),
    ])


def make_node_proto(
    inputs: list[str],
    outputs: list[str],
    name: str,
    op_type: str,
    attributes: list[bytes] | None = None,
) -> bytes:
    fields = []
    for inp in inputs:
        fields.append((1, 2, inp.encode("utf-8")))
    for out in outputs:
        fields.append((2, 2, out.encode("utf-8")))
    fields.append((3, 2, name.encode("utf-8")))
    fields.append((4, 2, op_type.encode("utf-8")))
    if attributes:
        for attr in attributes:
            fields.append((5, 2, attr))
    return encode_msg(fields)


def quantize_model(input_path: str, output_path: str) -> None:
    with open(input_path, "rb") as f:
        data = f.read()

    model_fields = parse_msg(data)
    new_model_fields = []

    for fn, wt, val in model_fields:
        if fn != 7:  # not GraphProto
            new_model_fields.append((fn, wt, val))
            continue

        graph_fields = parse_msg(val)
        new_graph_fields = []

        for gfn, gwt, gval in graph_fields:
            if gfn == 1:  # NodeProto
                nf = parse_msg(gval)
                op_types = [v.decode("utf-8") for f, _, v in nf if f == 4]
                inputs = [v.decode("utf-8") for f, _, v in nf if f == 1]
                outputs = [v.decode("utf-8") for f, _, v in nf if f == 2]

                if op_types == ["Gather"] and inputs and inputs[0] == "embeddings":
                    # Replace Gather(embeddings, idx) -> /Gather_output_0 ([N, dim])
                    # with Gather(embeddings_quantized, idx) -> /Gather_quant_output_0 ([N, dim], int8)
                    # + DequantizeLinear(/Gather_quant_output_0, embeddings_scale, axis=1) -> /Gather_output_0
                    quant_out = "/Gather_quant_output_0"
                    updated_nf = []
                    for nfn, nwt, nval in nf:
                        if nfn == 1 and nval == b"embeddings":
                            updated_nf.append((1, 2, b"embeddings_quantized"))
                        elif nfn == 2 and nval == outputs[0].encode("utf-8"):
                            updated_nf.append((2, 2, quant_out.encode("utf-8")))
                        else:
                            updated_nf.append((nfn, nwt, nval))

                    new_graph_fields.append((1, 2, encode_msg(updated_nf)))
                    # Omit optional zero_point since symmetric quantization has Z = 0 everywhere
                    dequant_node = make_node_proto(
                        inputs=[quant_out, "embeddings_scale"],
                        outputs=[outputs[0]],
                        name="/DequantizeEmbeddings",
                        op_type="DequantizeLinear",
                        attributes=[make_int_attr_proto("axis", 1)],
                    )
                    new_graph_fields.append((1, 2, dequant_node))
                else:
                    new_graph_fields.append((gfn, gwt, gval))

            elif gfn == 5:  # Initializer TensorProto
                tf = parse_msg(gval)
                tname = [v.decode("utf-8") for f, _, v in tf if f == 8][0]
                if tname == "embeddings":
                    dims = [v for f, _, v in tf if f == 1]
                    if len(dims) != 2:
                        raise ValueError(f"Expected 2D embeddings tensor, got dims={dims}")
                    rows, cols = dims
                    raw_fp32 = [v for f, _, v in tf if f == 9][0]
                    num_floats = len(raw_fp32) // 4
                    floats = struct.unpack(f"<{num_floats}f", raw_fp32)

                    # Compute per-channel (per-column, axis=1) symmetric INT8 scales
                    col_abs_max = [0.0] * cols
                    for r in range(rows):
                        base = r * cols
                        for c in range(cols):
                            av = abs(floats[base + c])
                            if av > col_abs_max[c]:
                                col_abs_max[c] = av

                    scales = [m / 127.0 if m > 0.0 else 1.0 for m in col_abs_max]
                    inv_scales = [1.0 / s for s in scales]

                    quant_bytes = bytearray(num_floats)
                    for r in range(rows):
                        base = r * cols
                        for c in range(cols):
                            q = int(round(floats[base + c] * inv_scales[c]))
                            if q > 127:
                                q = 127
                            elif q < -127:
                                q = -127
                            quant_bytes[base + c] = q & 0xFF

                    new_graph_fields.append(
                        (5, 2, make_tensor_proto("embeddings_quantized", dims, 3, bytes(quant_bytes)))
                    )
                    new_graph_fields.append(
                        (
                            5,
                            2,
                            make_tensor_proto(
                                "embeddings_scale",
                                [cols],
                                1,
                                struct.pack(f"<{cols}f", *scales),
                            ),
                        )
                    )
                else:
                    new_graph_fields.append((gfn, gwt, gval))
            else:
                new_graph_fields.append((gfn, gwt, gval))

        new_model_fields.append((7, 2, encode_msg(new_graph_fields)))

    out_bytes = encode_msg(new_model_fields)
    with open(output_path, "wb") as f:
        f.write(out_bytes)

    orig_mb = os.path.getsize(input_path) / (1024 * 1024)
    quant_mb = os.path.getsize(output_path) / (1024 * 1024)
    reduction = (1.0 - quant_mb / orig_mb) * 100.0
    print(
        f"Quantized (Per-Channel Symmetric INT8, axis=1, {cols} channels): "
        f"{input_path} ({orig_mb:.2f} MB) -> {output_path} ({quant_mb:.2f} MB), -{reduction:.1f}%"
    )


if __name__ == "__main__":
    src = sys.argv[1] if len(sys.argv) > 1 else "models/embedding_model.onnx"
    dst = sys.argv[2] if len(sys.argv) > 2 else "models/embedding_model_quant.onnx"
    quantize_model(src, dst)
