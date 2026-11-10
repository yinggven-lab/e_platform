import {fileURLToPath} from 'node:url';
import {statSync} from 'node:fs';
import {join} from 'node:path';

export const ruleEmbedding = Object.freeze({
  model: 'Xenova/bge-small-zh-v1.5',
  revision: '75c43b069aac4d136ba6bc1122f995fedcfd2781',
  dtype: 'int8',
  dimensions: 512,
});

const cacheDir = fileURLToPath(new URL('../../data/runtime/rag-models/', import.meta.url));
const modelDir = join(cacheDir, ruleEmbedding.model, ruleEmbedding.revision).replaceAll('\\', '/');
let extractor;

async function loadExtractor(download) {
  const files = ['config.json', 'tokenizer.json', 'tokenizer_config.json', 'onnx/model_int8.onnx'];
  const cached = files.every(name => statSync(join(modelDir, name), {throwIfNoEntry:false})?.size > 0);
  if (!cached && !download) throw new Error('缺少规则检索模型，请先运行 npm run rag:prepare。');
  const {pipeline} = await import('@huggingface/transformers');
  // Loading by absolute path keeps tokenizer metadata reads offline as well.
  return pipeline('feature-extraction', cached ? modelDir : ruleEmbedding.model, {
    revision: ruleEmbedding.revision, dtype: ruleEmbedding.dtype, device: 'cpu',
    cache_dir: cacheDir, local_files_only: cached,
    session_options: {intraOpNumThreads: 2, interOpNumThreads: 1},
  });
}

// Only the preparation command downloads weights. Requests encode text locally.
export function ruleEncoder({download = false} = {}) {
  extractor ??= loadExtractor(download).catch(error => { extractor = undefined; throw error; });
  return extractor;
}

export async function encodeRuleTexts(texts) {
  const encode = await ruleEncoder();
  const result = await encode(texts, {pooling: 'cls', normalize: true});
  try {
    const [rows, dimensions] = result.dims;
    if (rows !== texts.length || dimensions !== ruleEmbedding.dimensions ||
        !(result.data instanceof Float32Array) || !result.data.every(Number.isFinite)) {
      throw new Error('规则向量数量、维度或数值无效。');
    }
    return Array.from({length: rows}, (_, i) => result.data.slice(i * dimensions, (i + 1) * dimensions));
  } finally {
    result.dispose();
  }
}

export async function encodeRuleQuery(query) {
  const [vector] = await encodeRuleTexts(['为这个句子生成表示以用于检索相关文章：' + query]);
  return vector;
}
