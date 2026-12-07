const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const ts = require('typescript');
const { test } = require('node:test');
function setup(connected = true) {
  const calls = []; const exports = {};
  const client = {
    rpc: () => { throw new Error('Public username lookup is forbidden'); },
    auth: { signInWithPassword: async (input) => {
      calls.push(input); return { data: { user: { id: 'client' } }, error: null };
    } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: 'client' } }) }) }) }),
  };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/services/auth.ts'),'utf8'),{
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText, { exports,setTimeout,clearTimeout,require: name => {
    if(name==='@/lib/supabase')return { supabase: connected ? client : null };
    if(name==='@/services/profile')return { normalizeUsername:x=>x.trim().toLowerCase(),validateUsername:()=>null };
    throw new Error(name);
  } });
  return { auth: exports,calls };
}
test('Username and malformed email login never call the email directory or Auth', async () => {
  const s=setup();
  for(const input of ['alice','bob@example','x@example..com']) {
    assert.match((await s.auth.signInWithPhotoSync(input,'password')).message,/email address or Google/);
  }
  assert.equal(s.calls.length,0);
});
test('Email login normalizes its address and retains authenticated role routing', async () => {
  const s=setup(); const result=await s.auth.signInWithPhotoSync(' Alice@Example.Test ','password');
  assert.equal(result.route,'/home');
  assert.equal(s.calls[0].email,'alice@example.test');
});
test('Disconnected signup fails closed instead of granting prototype access', async () => {
  const s=setup(false);
  const result=await s.auth.signUpClientAccount({email:'alice@example.test',fullName:'Alice',username:'alice',password:'long-test-password'});
  assert.equal(result.route,undefined);
  assert.equal(result.message,"We couldn't create your account right now. Please try again later.");
});
