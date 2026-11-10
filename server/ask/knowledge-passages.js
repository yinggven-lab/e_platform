import {readdirSync, readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';

export const knowledgeRoot = new URL('../../data/knowledge/', import.meta.url);
const segmenter = new Intl.Segmenter('zh-CN', {granularity:'word'});
export function words(text) {
  return [...new Set([...segmenter.segment(text.toLowerCase())].filter(word => word.isWordLike).map(word => word.segment))];
}

export function readKnowledgeSections(folder = knowledgeRoot, documents) {
  const files = documents || readdirSync(folder).filter(file => file.endsWith('.md'));
  return files.flatMap(doc => {
    const content = readFileSync(new URL(doc,folder),'utf8');
    const hash = createHash('sha256').update(content).digest('hex').slice(0,12);
    return content.split(/(?=^## )/m).map((text,index) => ({
      doc, section:text.split('\n')[0].replace(/^#+\s*/, '').trim(), excerpt:text.trim(), hash, index,
    }));
  });
}

// The caller supplies only sections visible for the requested operation.
export function rankPassages(chunks, terms, indexText = chunk => chunk.excerpt) {
  const query = [...new Set(terms)].slice(0,80).map(term => '"' + term.replaceAll('"','""') + '"').join(' OR ');
  if (!chunks.length || !query) return new Map();
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE VIRTUAL TABLE search USING fts5(words)');
    const put = db.prepare('INSERT INTO search(rowid,words) VALUES (?,?)');
    chunks.forEach((chunk,index) => put.run(index+1,words(indexText(chunk)).join(' ')));
    const rows = db.prepare('SELECT rowid, -bm25(search) AS score FROM search WHERE search MATCH ? ORDER BY score DESC').all(query);
    return new Map(rows.map(row => [row.rowid-1,row.score]));
  } finally {
    db.close();
  }
}
