// A short-lived, in-memory view cache. No private responses are persisted or
// shared between browser sessions. Writes invalidate all dependent views.
export function createResourceCache(load){
  const entries=new Map();
  return {
    peek:path=>entries.get(path)?.data??null,
    clear:()=>entries.clear(),
    read(path,{force=false}={}){
      const saved=entries.get(path);
      if(saved?.pending)return saved.pending;
      if(!force&&saved?.data&&Date.now()-saved.at<30000)return Promise.resolve(saved.data);
      const entry={data:saved?.data??null,at:saved?.at??0};
      entries.delete(path);entries.set(path,entry);
      while(entries.size>60)entries.delete(entries.keys().next().value);
      entry.pending=Promise.resolve().then(()=>load(path)).then(data=>{
        if(entries.get(path)===entry){entry.data=data;entry.at=Date.now();}
        return data;
      }).finally(()=>{entry.pending=null;});
      return entry.pending;
    }
  };
}
