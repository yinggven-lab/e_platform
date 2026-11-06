import {AsyncLocalStorage} from 'node:async_hooks';
import {DatabaseSync} from 'node:sqlite';

// A cached connection can serve several requests. Attribute each execution,
// including repeated executions of one prepared statement, to its caller.
export const sqlObservation = new AsyncLocalStorage();
export class BusinessDatabase extends DatabaseSync {
  prepare(sql) {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql) || /\bFROM\s+metadata\b/i.test(sql)) return super.prepare(sql);
    let statement;
    try {
      statement=super.prepare(sql);
    } catch (error) {
      const counts=sqlObservation.getStore();
      if(counts) counts.failed++;
      throw error;
    }
    for(const method of ['get','all']){
      const execute=statement[method].bind(statement);
      statement[method]=(...args)=>{
        const counts=sqlObservation.getStore();
        if(!counts)return execute(...args);
        try {
          const result=execute(...args);
          counts.ok++;
          return result;
        } catch(error) {
          counts.failed++;
          throw error;
        }
      };
    }
    return statement;
  }
}
