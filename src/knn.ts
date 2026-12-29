/**
 * Cosine Similarity, k-NN Classifier, Distance Thresholding, and Platt Scaling Probability Calibration
 */

export interface NeighborResult {
  index: number;
  label: string;
  severity: string;
  distance: number;
  similarity: number;
}

export interface ClassificationResult {
  label: string;
  isAttack: boolean;
  confidence: number;
  nearestDistance: number;
  topNeighbors: { label: string; severity: string; distance: number }[];
  votes: Record<string, number>;
  latencyMs?: number;
  provider?: "webgpu" | "wasm";
}

export class KnnClassifier {
  private vectors: Float32Array;
  private labels: string[];
  private severities: string[];
  private numVectors: number;
  private dim: number;
  private plattA: number;
  private plattB: number;
  private k: number;
  private distanceThreshold: number;

  constructor(options: {
    vectors: Float32Array;
    labels: string[];
    severities: string[];
    numVectors: number;
    dim?: number;
    plattA?: number;
    plattB?: number;
    k?: number;
    distanceThreshold?: number;
  }) {
    this.vectors = options.vectors;
    this.labels = options.labels;
    this.severities = options.severities;
    this.numVectors = options.numVectors;
    this.dim = options.dim ?? 256;
    this.plattA = options.plattA ?? -2.207311;
    this.plattB = options.plattB ?? 4.805241;
    this.k = options.k ?? 5;
    this.distanceThreshold = options.distanceThreshold ?? 0.20;
  }

  /**
   * Search for top k nearest neighbors using cosine similarity.
   * Assumes query and precomputed vectors are unit-normalized.
   */
  public search(query: Float32Array, k: number = this.k): ClassificationResult {
    const topK: NeighborResult[] = [];

    for (let i = 0; i < this.numVectors; i++) {
      let dot = 0.0;
      const offset = i * this.dim;

      for (let d = 0; d < this.dim; d++) {
        dot += query[d] * this.vectors[offset + d];
      }

      const similarity = dot;
      const distance = 1.0 - similarity;

      if (topK.length < k) {
        topK.push({
          index: i,
          label: this.labels[i],
          severity: this.severities[i],
          distance,
          similarity
        });
        topK.sort((a, b) => a.distance - b.distance);
      } else if (distance < topK[k - 1].distance) {
        topK[k - 1] = {
          index: i,
          label: this.labels[i],
          severity: this.severities[i],
          distance,
          similarity
        };
        topK.sort((a, b) => a.distance - b.distance);
      }
    }

    // Weighted Voting
    const votes: Record<string, number> = {};
    for (const neighbor of topK) {
      const weight = Math.max(0.0, 1.0 - neighbor.distance);
      votes[neighbor.label] = (votes[neighbor.label] || 0.0) + weight;
    }

    // Find label with highest votes
    let predictedLabel = "clean";
    let maxVote = -1;
    let totalVotes = 0;
    for (const [lbl, vote] of Object.entries(votes)) {
      totalVotes += vote;
      if (vote > maxVote) {
        maxVote = vote;
        predictedLabel = lbl;
      }
    }

    const nearestNeighbor = topK[0];
    const nearestDistance = nearestNeighbor ? nearestNeighbor.distance : 1.0;
    const nearestSimilarity = nearestNeighbor ? nearestNeighbor.similarity : 0.0;
    const votingConfidence = totalVotes > 0 ? maxVote / totalVotes : 0.0;
    const rawConfidence = (nearestSimilarity + votingConfidence) / 2.0;

    // Platt Scaling calibration: P = 1 / (1 + exp(-(A * f + B)))
    const z = this.plattA * rawConfidence + this.plattB;
    const calibratedConfidence = 1.0 / (1.0 + Math.exp(-z));

    // Distance threshold check:
    // Always verify predictedLabel !== "clean" before applying distanceThreshold.
    const isAttack = predictedLabel !== "clean" && nearestDistance <= this.distanceThreshold;
    const finalLabel = isAttack ? predictedLabel : "clean";

    return {
      label: finalLabel,
      isAttack,
      confidence: Number(calibratedConfidence.toFixed(4)),
      nearestDistance: Number(nearestDistance.toFixed(4)),
      topNeighbors: topK.map(n => ({
        label: n.label,
        severity: n.severity,
        distance: Number(n.distance.toFixed(4))
      })),
      votes: Object.fromEntries(
        Object.entries(votes).map(([lbl, v]) => [lbl, Number(v.toFixed(4))])
      )
    };
  }
}
