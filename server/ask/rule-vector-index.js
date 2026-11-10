import {createHash} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {load as loadVec} from 'sqlite-vec';
import {ruleChunking} from '../../shared/rag-config.js';
import {encodeRuleQuery, encodeRuleChunks, ruleEmbedding, ruleEncoder} from './rule-embeddings.js';

export const ruleIndexFile = 'rule-vectors-'+ruleChunking+'.sqlite';
export const defaultRuleIndexPath = fileURLToPath(new URL('../../data/runtime/'+ruleIndexFile, import.meta.url));
const encoderId = JSON.stringify([ruleEmbedding, 'cls', 'l2-normalized', 'complete-passage']);
export function embeddingFingerprint(text) {
  return createHash('sha256').update(encoderId).update('\0').update(text).digest('hex');
}

function openIndex(path, readOnly) {
  const db = new DatabaseSync(path, {readOnly, allowExtension: true, timeout: 5000});
  try {
    loadVec(db);
    db.enableLoadExtension(false);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function indexMatches(chunks,path) {
  let db;
  try {
    db=openIndex(path,true);
    const rows=db.prepare('SELECT id, fingerprint FROM rule_vectors').all();
    const stored=new Map(rows.map(r=>[r.id,r.fingerprint]));
    return stored.size===chunks.length&&chunks.every(c=>stored.get(c.id)===c.fingerprint);
  }catch{return false;}finally{db?.close();}
}

// Encodings are prepared outside the write transaction. Readers see a complete generation.
export async function prepareRuleIndex(chunks, path = defaultRuleIndexPath, {download=true}={}) {
  if(chunks.length)await ruleEncoder({download});
  mkdirSync(dirname(path), {recursive: true});
  const db = openIndex(path, false);
  try {
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS rule_vectors (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL,
        embedding BLOB NOT NULL CHECK (typeof(embedding)='blob' AND vec_length(embedding)=${ruleEmbedding.dimensions})
      ) STRICT`);
    const stored = new Map(db.prepare('SELECT id, fingerprint, embedding FROM rule_vectors').all().map(r => [r.id, r]));
    const changed = chunks.filter(c => stored.get(c.id)?.fingerprint !== c.fingerprint);
    for (let from = 0; from < changed.length; from += 8) {
      const batch = changed.slice(from, from + 8);
      const vectors = await encodeRuleChunks(batch);
      batch.forEach((c, i) => stored.set(c.id, {fingerprint:c.fingerprint, embedding:vectors[i]}));
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      const save = db.prepare(`INSERT INTO rule_vectors (id, fingerprint, embedding) VALUES (?,?,?)
        ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint, embedding=excluded.embedding
        WHERE rule_vectors.fingerprint<>excluded.fingerprint`);
      for (const c of chunks) save.run(c.id, c.fingerprint, stored.get(c.id).embedding);
      const removed = db.prepare('DELETE FROM rule_vectors WHERE id NOT IN (SELECT value FROM json_each(?))')
        .run(JSON.stringify(chunks.map(c => c.id))).changes;
      db.exec('COMMIT');
      return {passages: chunks.length, encoded: changed.length, removed, dimensions: ruleEmbedding.dimensions,
        sqliteVec: db.prepare('SELECT vec_version() AS version').get().version};
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } finally {
    db.close();
  }
}

export async function nearestRuleChunks(query, candidates, limit, path = defaultRuleIndexPath) {
  if (!candidates.length) return [];
  const vector = await encodeRuleQuery(query);
  const db = openIndex(path, true);
  try {
    // The live manifest supplies all authorized (chunk ID, embedding fingerprint) pairs.
    // Score this set before LIMIT so forbidden or stale candidates cannot displace a result.
    const keys = candidates.map(c => [c.id, c.fingerprint]);
    const rows = db.prepare(`SELECT v.id, vec_distance_cosine(v.embedding, ?) AS distance, COUNT(*) OVER () AS indexed
      FROM json_each(?) AS allowed JOIN rule_vectors AS v
        ON v.id = json_extract(allowed.value, '$[0]') AND v.fingerprint = json_extract(allowed.value, '$[1]')
      ORDER BY distance, v.id LIMIT ?`).all(vector, JSON.stringify(keys), limit);
    if (rows[0]?.indexed !== candidates.length) throw new Error('规则向量索引与原文版本不一致，请运行 npm run rag:prepare。');
    return rows;
  } finally {
    db.close();
  }
}
