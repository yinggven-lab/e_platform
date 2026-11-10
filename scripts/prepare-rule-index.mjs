import {knowledgeInventory, ruleChunks} from '../server/ask/rule-knowledge.js';
import {ruleEmbedding} from '../server/ask/rule-embeddings.js';
import {prepareRuleIndex} from '../server/ask/rule-vector-index.js';
import {activeRag} from '../server/ask/rag-settings.js';
import {runtimeStore} from '../server/ask/runtime-store.js';

knowledgeInventory();
const rag=activeRag(runtimeStore());
const result = await prepareRuleIndex(ruleChunks(undefined,undefined,rag.config.chunking,rag.config),rag.indexPath);
console.log(JSON.stringify({model:ruleEmbedding.model, revision:ruleEmbedding.revision, ...result}, null, 2));
