import {get,head,put,del,BlobNotFoundError,BlobPreconditionFailedError} from '@vercel/blob';

// Short-lived project identity accesses only the connected private Blob store.
// Bypass the CDN so an immediately following request sees the committed version.
export const blobStorage={
  async read(path){
    try{
      // Conditional writes use the storage API's revision. The HTTP download
      // may have a quoted/representation-specific ETag. Read metadata first:
      // if a writer intervenes before the download, our next CAS safely fails.
      const metadata=await head(path);
      const result=await get(path,{access:'private',useCache:false});
      if(!result)return null;
      if(result.statusCode!==200)throw new Error('Unexpected workspace storage response');
      if(!metadata.etag)throw new Error('Missing workspace storage revision');
      return {bytes:Buffer.from(await new Response(result.stream).arrayBuffer()),etag:metadata.etag};
    }catch(error){if(error instanceof BlobNotFoundError)return null;throw error;}
  },
  async write(path,bytes,etag){
    try{
      return (await put(path,bytes,{access:'private',addRandomSuffix:false,allowOverwrite:Boolean(etag),
        ...(etag?{ifMatch:etag}:{}),contentType:'application/octet-stream'})).etag;
    }catch(error){
      if(error instanceof BlobPreconditionFailedError||/already exists/i.test(error.message))
        throw Object.assign(new Error('工作区刚被另一项操作更新，请刷新后重试。'),{status:409});
      throw error;
    }
  },
  async remove(path,etag){await del(path,{ifMatch:etag});}
};
