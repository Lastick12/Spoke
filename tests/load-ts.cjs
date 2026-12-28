const {buildSync} = require('../client/node_modules/esbuild');
const path = require('node:path');
module.exports = file => {
  const entry = path.resolve(__dirname,'..',file);
  const js = buildSync({entryPoints:[entry],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text;
  const mod={exports:{}};
  new Function('module','exports','require',js)(mod,mod.exports,require);
  return mod.exports;
};
