import { CliRequest, commandPattern } from '../../../shared/harness/cliRequest';
import { cliCatalog } from './cliCatalog';
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import {
  fileServer,
  ExplainSchema,
  ShowSchema,
  explainHelp,
  showHelp,
  safeLocation,
  type Location,
} from '../../../shared/harness/presentation';

const listHelp =
  'List Studio CLI commands and on-demand tools before installing software or requesting a missing command.';
const requestHelp =
  'Draft a request in chat to add a missing CLI to Studio after checking cli_list. The user decides whether to send feedback. This cannot install software.';
const drafted =
  'Draft shown in chat. Only the user can send feedback. No software was installed.';
const recorded = 'Recorded in chat. The reader can open and inspect the file.';
export function claudeFileTools(cwd: string, catalog = cliCatalog()) {
  const respond = (locations: Location[]) => {
    const ok = locations.every((loc) => safeLocation(loc, cwd));
    return Promise.resolve({
      isError: !ok,
      content: [
        {
          type: 'text' as const,
          text: ok ? recorded : 'Use workspace paths and valid line ranges.',
        },
      ],
    });
  };
  const tools = [
    tool('cli_list', listHelp, {}, () =>
      Promise.resolve({
        content: [{ type: 'text' as const, text: catalog }],
      }),
    ),
    tool('cli_request', requestHelp, CliRequest.shape, () =>
      Promise.resolve({
        content: [{ type: 'text' as const, text: drafted }],
      }),
    ),
    tool('file_show', showHelp, ShowSchema.shape, (args) => respond([args])),
    tool('file_explain', explainHelp, ExplainSchema.shape, (args) =>
      respond(args.steps.flatMap((s) => s.locations)),
    ),
  ];
  return {
    server: createSdkMcpServer({ name: fileServer, tools }),
    names: tools.map((t) => 'mcp__' + fileServer + '__' + t.name),
  };
}

// The app-server supports MCP on start and resume. This stdio server has no
// file access or actions. Completed tool arguments travel in the normal thread
// event stream. The viewer validates them again before loading any content.
export function codexFileArgs(execPath: string, catalog = cliCatalog()) {
  const tools = [
    {
      name: 'cli_list',
      description: listHelp,
      inputSchema: z.toJSONSchema(z.strictObject({})),
    },
    {
      name: 'cli_request',
      description: requestHelp,
      inputSchema: z.toJSONSchema(CliRequest),
    },
    {
      name: 'file_show',
      description: showHelp,
      inputSchema: z.toJSONSchema(ShowSchema),
    },
    {
      name: 'file_explain',
      description: explainHelp,
      inputSchema: z.toJSONSchema(ExplainSchema),
    },
  ];
  const script = `const tools=${JSON.stringify(tools)};
 require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 let m;try{m=JSON.parse(line)}catch{return}
 if(m.id==null)return;
 let result;
 if(m.method==='initialize')result={protocolVersion:m.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'ugly_files',version:'1.0.0'}};
 if(m.method==='ping')result={};
 if(m.method==='tools/list')result={tools};
 if(m.method==='tools/call'&&tools.some(t=>t.name===m.params?.name)){
 const a=m.params.arguments;
 if(m.params.name==='cli_list'){
 result={isError:false,content:[{type:'text',text:${JSON.stringify(catalog)}}]};
 }else if(m.params.name==='cli_request'){
 const ok=typeof a?.command==='string'&&new RegExp(${JSON.stringify(commandPattern.source)}).test(a.command)&&typeof a.reason==='string'&&a.reason.trim().length>0&&a.reason.trim().length<=500&&Object.keys(a).length===2;
 result={isError:!ok,content:[{type:'text',text:ok?${JSON.stringify(drafted)}:'Provide a command name and a short public reason.'}]};
 }else{
 const locs=m.params.name==='file_show'?[a]:Array.isArray(a?.steps)?a.steps.flatMap(s=>s?.locations):[];
 const ok=locs.length>0&&locs.every(l=>typeof l?.file==='string'&&l.file&&!l.file.split('/').includes('..')&&(!l.endLine||l.startLine<=l.endLine));
 result={isError:!ok,content:[{type:'text',text:ok?${JSON.stringify(recorded)}:'Use workspace paths and valid line ranges.'}]};
 }
 }
 console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,...(result?{result}:{error:{code:-32601,message:'Unknown method'}})}));
 });`;
  const key = 'mcp_servers.' + fileServer + '.';
  return [
    'app-server',
    '-c',
    key + 'command=' + JSON.stringify(execPath),
    '-c',
    key + 'args=' + JSON.stringify(['-e', script]),
    '-c',
    key + 'env={ELECTRON_RUN_AS_NODE="1"}',
  ];
}
