const fs=require('node:fs')
const source=file=>fs.readFileSync(file,'utf8')
const worker=[source('quality.js').slice(source('quality.js').indexOf('const defaults=')),source('worker.js')].join('\n')
const files=['parser.js','store.js','backup.js','quality.js','knowledge.js','browse.js','scan.js','stream.js','conversation.js','view.js']
fs.writeFileSync('main.js',files.map(source).join('\n')+'\nconst workerCode='+JSON.stringify(worker)+'\n')

