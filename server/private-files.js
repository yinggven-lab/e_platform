// Block raw server files before either the production static handler or Vite.
export function privateFiles(req,res,next){
  if(req.path.startsWith('/api/'))return next();
  let path;
  try{path=decodeURIComponent(req.path).replaceAll('\\','/');}catch{return res.sendStatus(400);}
  if(/(?:^|\/)(?:data|server|configs|scripts|evidence)(?:\/|$)|(?:^|\/)\.env(?:[./]|$)|\.(?:sqlite|sqlite-wal|sqlite-shm|db)(?:$|\/)/i.test(path))return res.sendStatus(403);
  next();
}
