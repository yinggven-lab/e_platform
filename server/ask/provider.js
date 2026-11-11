import { answerInput,promptMessages } from '../../shared/prompt-templates.js';
import { runtimeStore } from './runtime-store.js';
import {generationSettings} from './model-settings.js';

export class AskError extends Error {}
const unavailable=message=>Object.assign(new AskError(message),{code:'MODEL_UNAVAILABLE'});
export function providerConfig(env = process.env, store = runtimeStore()) {
  return store.get('settings', 'model') || { provider: env.ASK_PROVIDER || 'mock', baseURL: env.ASK_BASE_URL || '', key: env.ASK_API_KEY || '', model: env.ASK_MODEL || '' };
}
export function publicConfig(c) { return { provider: c.provider, model: c.model || null, baseURL: c.baseURL || '', hasKey: Boolean(c.key), configured: c.provider === 'mock' || Boolean(c.key && c.model && c.baseURL), realModel: c.provider === 'openai-compatible' && Boolean(c.key && c.model && c.baseURL) }; }
export function validateModelConfig(value, previous) {
  if (value.provider === 'mock') return { provider: 'mock', baseURL: '', key: '', model: '' };
  let url; try { url = new URL(value.baseURL); } catch { throw new AskError('请输入有效的接口基础地址，例如 https://服务地址/v1。'); }
  if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) throw new AskError('接口地址需为 HTTPS（本机服务可用 HTTP），且不能含密钥或查询参数。');
  const key = typeof value.key === 'string' && value.key.trim() ? value.key.trim() : previous?.baseURL?.replace(/\/$/,'')===url.toString().replace(/\/$/,'') ? previous.key : null;
  if (value.provider !== 'openai-compatible' || !key || typeof value.model !== 'string' || !value.model.trim() || value.model.length > 200 || key.length > 4000) throw new AskError('请选择兼容接口，填写模型名称和服务端密钥。');
  return { provider: value.provider, baseURL: url.toString().replace(/\/$/, ''), key, model: value.model.trim() };
}
export async function jsonModel({ messages, config, signal, fetchImpl = fetch, validate, temperature = generationSettings.answer.temperature, maxTokens = generationSettings.answer.maxTokens, thinking }) {
  if (config.provider !== 'openai-compatible' || !config.baseURL || !config.key || !config.model) throw unavailable('问数模型尚未配置完整，请在运营后台的模型连接中填写接口地址、模型与密钥。');
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetchImpl(config.baseURL.replace(/\/$/, '') + '/chat/completions', {
        method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + config.key },
        body: JSON.stringify({ model: config.model, messages, temperature, max_tokens: maxTokens, ...(thinking?{thinking}:{}), response_format: { type: 'json_object' } }),
      });
    } catch { signal?.throwIfAborted();throw unavailable('模型连接失败，请检查模型连接后重试。'); }
    if (!response.ok) {
      const reason = { 400: '模型不接受当前 JSON 输出协议', 401: '问数模型密钥无效', 402: '问数模型账户余额不足', 403: '问数模型访问被拒绝', 404: '问数模型或接口地址不存在', 429: '问数模型请求被限流' }[response.status] || '问数模型服务暂时不可用';
      throw unavailable(reason + '，请检查模型连接后重试。');
    }
    let json;
    try{json=await response.json();}catch(e){signal?.throwIfAborted();if(e instanceof SyntaxError)throw Object.assign(new AskError('模型接口响应不是有效 JSON。'),{code:'JSON_PARSE_FAILED'});throw unavailable('模型接口的响应无法读取，请检查模型连接后重试。');}
    const content = json?.choices?.[0]?.message?.content;
    if(typeof content!=='string')throw unavailable('模型接口未返回消息正文，请检查模型连接后重试。');
    let value,parseError; try { value = JSON.parse(content); } catch (e) { parseError=e.message; }
    if (!parseError && validate(value)) return value;
    if (parseError && attempt===1) throw Object.assign(new AskError('模型返回的内容在重试后仍不是有效 JSON。'),{code:'JSON_PARSE_FAILED',evidenceIssue:'invalid_json'});
    const errors=parseError?[{path:'JSON',message:parseError}]:validate.errors?.map(({instancePath,message})=>({path:instancePath,message}));
    messages.push({ role: 'assistant', content: typeof content === 'string' ? content.slice(0, 20000) : '{}' }, { role: 'user', content: '输出结构或引用未通过校验。请只返回符合约束的 JSON 对象，引用只能来自输入。'+(errors?'结构错误：'+JSON.stringify(errors).slice(0,3000):'') });
  }
  return null;
}
// The model selects grounded explanatory facts. Only server-computed text can be displayed.
export async function composeAnswer({ question, facts, knowledge = [], config, prompt, signal, fetchImpl = fetch, fixedWorkflow }) {
  const required=facts.filter(f=>f.required).map(f=>f.id),known=new Map(facts.map(f=>[f.id,f]));
  const valid=v=>{
    if(!v||Object.keys(v).length!==1||!Array.isArray(v.paragraphs)||!v.paragraphs.length||v.paragraphs.length>facts.length)return false;
    if(v.paragraphs.some(p=>!Array.isArray(p)||!p.length||p.some(id=>typeof id!=='string'||!known.has(id))))return false;
    const ids=v.paragraphs.flat();
    return new Set(ids).size===ids.length&&required.every(id=>ids.includes(id));
  };
  // A fixed query with one required, verified fact has exactly one legal
  // composition. Preserve the same provenance and publication checks.
  const deterministic=config.provider==='mock'||Boolean(fixedWorkflow && facts.length===1 && required.length===1);
  const result=deterministic?{paragraphs:[required]}:await jsonModel({config,signal,fetchImpl,
    messages:promptMessages('answer',prompt,{input:answerInput({question,facts,knowledge})}),validate:valid});
  if(!result)throw Object.assign(new AskError('统一回答两次未通过事实引用校验，本次未发布答案，请重试。'),{code:'INVALID_REPLY'});
  // Preserve the model's grouping, but a clarification must not bury an available answer.
  const paragraphs=result.paragraphs.map(ids=>[...ids]);
  const resultGroup=paragraphs.findIndex(ids=>ids.some(id=>known.get(id).role==='result'));
  if(resultGroup>=0){
    const [group]=paragraphs.splice(resultGroup,1),i=group.findIndex(id=>known.get(id).role==='result');
    group.unshift(...group.splice(i,1));paragraphs.unshift(group);
  }
  return {content:paragraphs.map(ids=>ids.map(id=>known.get(id).text).join('')).join('\n\n'),
    composition:{mode:deterministic?'规则组织':'模型选取解释 · 数字规则计算',factIds:paragraphs.flat(),paragraphs}};
}
