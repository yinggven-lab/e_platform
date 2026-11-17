import {readFile,writeFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createServer} from 'vite';

// Render the actual product components during the build, with an empty visitor
// session. The first response contains the workbench, even before JS arrives.
export async function prerenderWorkbench(root,output){
  const server=await createServer({root,server:{middlewareMode:true},appType:'custom',logLevel:'error'});
  try{
    const {render}=await server.ssrLoadModule('/src/prerender.jsx');
    const template=await readFile(join(output,'index.html'),'utf8');
    for(const [path,file] of [['/','index.html'],['/ops','admin.html']]){
      let html=template.replace('<div id="root"></div>',`<div id="root" data-prerender="${path}">${await render(path)}</div>`);
      if(path==='/ops'){
        const styles=(await readdir(join(output,'assets'))).filter(name=>name.startsWith('Admin-')&&name.endsWith('.css'));
        html=html.replace('</head>',styles.map(name=>`<link rel="stylesheet" href="/assets/${name}">`).join('')+'</head>');
      }
      await writeFile(join(output,file),html);
    }
  }finally{await server.close();}
}
