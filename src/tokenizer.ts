/**
 * Unigram Tokenizer with Metaspace & Trie
 * Matches HuggingFace / Model2Vec Unigram tokenization pipeline
 */

interface TrieNode {
  id?: number;
  children: Map<string, TrieNode>;
}

export interface TokenizerConfig {
  max_length?: number;
  pad_token_id?: number;
  unk_token_id?: number;
  metaspace_replacement?: string;
}

export class Model2VecTokenizer {
  private root: TrieNode = { children: new Map() };
  public maxLength: number;
  public padTokenId: number;
  public unkTokenId: number;
  public metaspace: string;
  private punctuation = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';

  constructor(vocab: Record<string, number>, config: TokenizerConfig = {}) {
    this.maxLength = config.max_length ?? 128;
    this.padTokenId = config.pad_token_id ?? 0;
    this.unkTokenId = config.unk_token_id ?? 1;
    this.metaspace = config.metaspace_replacement ?? "▁";
    this.buildTrie(vocab);
  }

  private buildTrie(vocab: Record<string, number>) {
    for (const [token, id] of Object.entries(vocab)) {
      let node = this.root;
      for (let i = 0; i < token.length; i++) {
        const char = token[i];
        if (!node.children.has(char)) {
          node.children.set(char, { children: new Map() });
        }
        node = node.children.get(char)!;
      }
      node.id = id;
    }
  }

  public normalizeText(text: string): string {
    const safeText = typeof text === "string" ? text : String(text ?? "");
    let result = safeText.toLowerCase();
    for (let i = 0; i < this.punctuation.length; i++) {
      const p = this.punctuation[i];
      result = result.split(p).join(` ${p} `);
    }
    return result.replace(/\s+/g, " ").trim();
  }

  public unigramTokenize(text: string): number[] {
    if (!text) return [this.unkTokenId];
    const tokens: number[] = [];
    let pos = 0;

    while (pos < text.length) {
      let node = this.root;
      let bestId: number | null = null;
      let bestLen = 0;
      let matchLen = 0;

      for (let i = pos; i < text.length; i++) {
        const char = text[i];
        if (!node.children.has(char)) break;
        node = node.children.get(char)!;
        matchLen++;
        if (node.id !== undefined) {
          bestId = node.id;
          bestLen = matchLen;
        }
      }

      if (bestId !== null) {
        tokens.push(bestId);
        pos += bestLen;
      } else {
        // Advance cleanly across UTF-16 surrogate pairs (e.g. 4-byte Unicode / emoji)
        const cp = text.codePointAt(pos);
        const step = cp !== undefined && cp > 0xffff ? 2 : 1;
        tokens.push(this.unkTokenId);
        pos += step;
      }
    }
    return tokens.length > 0 ? tokens : [this.unkTokenId];
  }

  public tokenize(text: string): { tokenIds: BigInt64Array; attentionMask: BigInt64Array } {
    const normalized = this.normalizeText(text);
    const words = normalized.split(/\s+/).filter(Boolean);
    const metaspaceText = words.map(w => `${this.metaspace}${w}`).join("");

    const ids = this.unigramTokenize(metaspaceText).slice(0, this.maxLength);

    const tokenIds = new BigInt64Array(this.maxLength);
    const attentionMask = new BigInt64Array(this.maxLength);

    for (let i = 0; i < this.maxLength; i++) {
      if (i < ids.length) {
        tokenIds[i] = BigInt(ids[i]);
        attentionMask[i] = 1n;
      } else {
        tokenIds[i] = BigInt(this.padTokenId);
        attentionMask[i] = 0n;
      }
    }

    return { tokenIds, attentionMask };
  }
}
