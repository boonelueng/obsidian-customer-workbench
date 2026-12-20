const fs=require('node:fs')
fs.writeFileSync('main.js',['parser.js','store.js','quality.js','view.js'].map(f=>fs.readFileSync(f,'utf8')).join('\n'))

