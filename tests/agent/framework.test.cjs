const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const source=path.resolve(__dirname,'../..');

function fixture(t) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'office-framework-'));
  t.after(()=>fs.rmSync(temp,{recursive:true,force:true,maxRetries:4,retryDelay:100}));
  const dir=path.join(temp,'repo'); fs.mkdirSync(dir);
  function run(bin,args,cwd=dir,expected=0) {
    const env={...process.env};
    for(const key of Object.keys(env)) if(/^GIT_(INDEX_FILE|DIR|WORK_TREE|PREFIX|COMMON_DIR)$/i.test(key)) delete env[key];
    const out=spawnSync(bin,args,{cwd,env,encoding:'utf8'});
    const log=out.stdout+out.stderr;
    assert.equal(out.status,expected,log);
    return log;
  }
  const git=(...args)=>run('git',args);
  const cli=(...args)=>run(process.execPath,['agents/bin/coord.cjs',...args]);
  git('init','-b','dev/office-suite');
  git('config','user.name','Synthetic Tester'); git('config','user.email','tester@example.invalid');
  for(const sub of ['hooks','bin']) fs.cpSync(path.join(source,'agents',sub),path.join(dir,'agents',sub),{recursive:true});
  const tasks = path.join(dir, 'agents/tasks');
  fs.mkdirSync(tasks);
  for (const [id, owner, depends_on] of [['T-002', 'gemini', []], ['T-010', 'codex', []], ['T-011', 'gemini', ['T-010']]]) {
    const card = { id, title: 'Synthetic task ' + id, owner, reviewer: owner === 'codex' ? 'gemini' : 'codex',
      level: 'L0', depends_on, status: 'OPEN', branch: 'task/' + id + '-fixture' };
    const metadata = Object.entries(card).map(([key, value]) => key + ': ' + JSON.stringify(value));
    fs.writeFileSync(path.join(tasks, id + '.md'), ['---', ...metadata, '---', ''].join('\n'));
  }
  fs.mkdirSync(path.join(dir,'agents/chat'));
  fs.writeFileSync(path.join(dir,'agents/chat/README.md'),'test\n');
  const scripts=Object.fromEntries(['lint','typecheck','contract:check','test','test:browser','test:demo','test:pilot','demo:agent'].map(n=>[n,'node -e "process.exit(0)" --']));
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify({scripts}));
  git('add','.'); git('commit','-m','bootstrap'); cli('setup');
  return {dir,temp,git,run,cli};
}

test('claim enforces dependency and owner, reserves one isolated branch and surfaces its board and chat',t=>{
  if (!fs.existsSync(path.join(source, 'agents/bin/coord.cjs'))) {
    t.skip('Skipped in public export: requires omitted agents/ framework files.');
    return;
  }
  const {dir,temp,cli,run,git}=fixture(t);
  const reject=(...args)=>run(process.execPath,['agents/bin/coord.cjs','claim',...args],dir,1);
  assert.match(reject('T-011','gemini'),/Dependency pending/);
  assert.match(reject('T-002','codex'),/wrong owner/);
  cli('claim','T-002','gemini');
  const dest=path.join(temp,'wt-T-002');
  assert.match(cli('board'),/T-002 CLAIMED/);
  assert.match(cli('chat','1'),/## Context[\s\S]+## Verified/);
  assert.equal(git('status','--porcelain'),'');
  assert.match(run('git',['branch','--show-current'],dest),/task\/T-002-/);
  reject('T-002','gemini');
  const flags=['--agent','gemini','--task','T-002','--type','HANDOFF','--done','Synthetic check','--verified','UNVERIFIED','--questions','None','--needs','Review'];
  run(process.execPath,['agents/bin/coord.cjs','post',...flags,'--context','Safe synthetic message'],dest);
  assert.match(cli('chat','1'),/Safe synthetic message/);
  const fake='AI'+'za'+'x'.repeat(32);
  const err=run(process.execPath,['agents/bin/coord.cjs','post',...flags,'--context',fake],dest,1);
  assert.ok(!err.includes(fake));
});
test('installed hooks protect branches, staged content, message prefixes and merge exemptions',t=>{
  if (!fs.existsSync(path.join(source, 'agents/bin/coord.cjs'))) {
    t.skip('Skipped in public export: requires omitted agents/ framework files.');
    return;
  }
  const {dir,git,run}=fixture(t);
  function stage(name,value) {fs.writeFileSync(path.join(dir,name),value);git('add','-f','--',name);}
  function commit(message,code) {return run('git',['commit','--allow-empty','-m',message],dir,code);}
  assert.match(commit('T-002: direct',1),/Protected branch/);
  git('switch','-c','main');assert.match(commit('T-002: direct',1),/Protected branch/);
  git('switch','-c','task/T-002-test');
  stage('.env.local','synthetic');assert.match(commit('T-002: stage',1),/environment file/);
  git('rm','--cached','.env.local');
  for(const sample of ['AI'+'za'+'x'.repeat(32),'A'+'Q.'+'x'.repeat(30),'-----'+'BEGIN PRIVATE KEY'+'-----','{"private_'+'key":"synthetic-material"}']) {
    stage('candidate',sample);fs.writeFileSync(path.join(dir,'candidate'),'clean working tree');
    const result=commit('T-002: stage',1);assert.match(result,/Sensitive staged/);assert.ok(!result.includes(sample));
  }
  stage('candidate','safe');
  assert.match(commit('invalid',1),/Expected T-###/);commit('T-002: safe synthetic fixture',0);
  git('switch','dev/office-suite');git('merge','--no-ff','task/T-002-test','-m','Merge synthetic task');
  assert.equal(git('rev-list','--parents','-1','HEAD').trim().split(' ').length,3);
  assert.match(run(process.execPath,['agents/bin/hook.cjs','pre-push']),/L1 PASS/);
  const manifest=JSON.parse(fs.readFileSync(path.join(dir,'package.json')));
  manifest.scripts.test='node -e "process.exit(4)"';
  fs.writeFileSync(path.join(dir,'package.json'),JSON.stringify(manifest));
  assert.match(run('git',['hook','run','pre-push'],dir,1),/L1 FAIL/);
});
test('gate runs every command and propagates failure',t=>{
  if (!fs.existsSync(path.join(source, 'agents/bin/coord.cjs'))) {
    t.skip('Skipped in public export: requires omitted agents/ framework files.');
    return;
  }
  const {dir,cli,run}=fixture(t);
  const file=path.join(dir,'package.json'), manifest=JSON.parse(fs.readFileSync(file));
  manifest.scripts['test:demo']='node -e "process.exit(7)"';
  fs.writeFileSync(file,JSON.stringify(manifest));
  const log=run(process.execPath,['agents/bin/coord.cjs','gate','L2'],dir,1);
  assert.match(log,/test:demo exit 7/);assert.match(log,/demo:agent exit 0/);assert.match(log,/L2 FAIL/);
  assert.match(cli('gate','L0'),/L0 PASS/);
});
