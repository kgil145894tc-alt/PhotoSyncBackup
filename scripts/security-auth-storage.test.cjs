const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const authStoragePath = require.resolve('../src/lib/auth-storage.native.ts');

function loadTypeScript(filename, imports) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports, Uint8Array, ArrayBuffer, atob, btoa, require: name => {
    assert(Object.hasOwn(imports, name), `Unexpected import: ${name}`);
    return imports[name];
  } });
  return exports;
}

function installedAesWrapper(nativeModule) {
  const directory = path.join(path.dirname(require.resolve('expo-crypto/package.json')), 'src/aes');
  return loadTypeScript(path.join(directory, 'index.ts'), {
    './ExpoCryptoAES': { __esModule: true, default: nativeModule },
    './aes.types': loadTypeScript(path.join(directory, 'aes.types.ts'), {}),
    './web-utils': loadTypeScript(path.join(directory, 'web-utils.ts'), {}),
  });
}

function setup({ localRead, records = new Map(), secrets = new Map(), source } = {}) {
  let failSecureWrite=false;
  class Key {
    constructor(bytes) { this.bytes=bytes; }
    static async generate() { return new Key(crypto.randomBytes(32)); }
    static async import(value,encoding) {
      const bytes=Buffer.from(value,encoding);
      assert([16,24,32].includes(bytes.length), 'Invalid AES key length');
      return new Key(bytes);
    }
    async encoded(encoding) { return this.bytes.toString(encoding); }
  }
  class SealedData {
    static fromCombined(value) {
      // Expo SDK 57's Android Kotlin bridge declares ByteArray and its C++
      // converter accepts only Uint8Array, despite the public string overload.
      assert(value instanceof Uint8Array, 'Android fromCombined requires Uint8Array');
      return Buffer.from(value);
    }
  }
  const nativeAes = {
    EncryptionKey: Key,
    SealedData,
    encryptAsync: async (value,key,{additionalData}) => {
      const nonce=crypto.randomBytes(12); const cipher=crypto.createCipheriv('aes-256-gcm',key.bytes,nonce);
      cipher.setAAD(Buffer.from(additionalData, 'base64'));
      const combined=Buffer.concat([nonce,cipher.update(value),cipher.final(),cipher.getAuthTag()]);
      return { combined:async ()=>combined.toString('base64') };
    },
    decryptAsync: async (value,key,{additionalData}) => {
      const decipher=crypto.createDecipheriv('aes-256-gcm',key.bytes,value.subarray(0,12));
      decipher.setAAD(Buffer.from(additionalData, 'base64'));decipher.setAuthTag(value.subarray(-16));
      return Buffer.concat([decipher.update(value.subarray(12,-16)),decipher.final()]);
    },
  };
  // Exercise the installed public JS wrapper, including its binary/AAD
  // conversion, rather than replacing its behavior with a permissive mock.
  const aes = {
    ...installedAesWrapper(nativeAes), CryptoDigestAlgorithm: { SHA256:'sha256' },
    digestStringAsync: async (algorithm,value) => crypto.createHash(algorithm).update(value).digest('hex'),
  };
  const imports={
    '@react-native-async-storage/async-storage': { __esModule:true,default:{ getItem:async k=>localRead ? localRead(k) : records.get(k)??null,setItem:async(k,v)=>{records.set(k,v);},removeItem:async k=>{records.delete(k);} } },
    'expo-crypto':aes,
    'expo-secure-store': { WHEN_UNLOCKED_THIS_DEVICE_ONLY:1,getItemAsync:async k=>secrets.get(k)??null,
      setItemAsync:async(k,v)=>{if(failSecureWrite)throw new Error('Keystore unavailable');secrets.set(k,v);},deleteItemAsync:async k=>{secrets.delete(k);} },
  };
  const exports={};
  vm.runInNewContext(ts.transpileModule(source ?? fs.readFileSync(authStoragePath,'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS},
  }).outputText,{exports,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,atob,btoa,require:n=>imports[n]});
  return {storage:exports.authStorage,diagnostic:exports.getAuthStorageDiagnosticCode,records,secrets,aes,failWrites:()=>{failSecureWrite=true;}};
}

test('Installed Expo AES wrapper reaches the Android Uint8Array-only combined-data contract', () => {
  const s=setup();const combined=crypto.randomBytes(48);
  assert.throws(()=>s.aes.AESSealedData.fromCombined(combined.toString('base64')), /requires Uint8Array/);
  assert.deepEqual(s.aes.AESSealedData.fromCombined(new Uint8Array(combined)), combined);
});

test('A cold restart restores existing encrypted sessions without rewriting the ciphertext or key', async()=>{
  const writer=setup();const value=JSON.stringify({access_token:'synthetic-access',user:{name:'José 😀'}});
  await writer.storage.setItem('auth-a',value);
  const ciphertext=writer.records.get('auth-a');const savedKeys=[...writer.secrets.entries()];
  const source=fs.readFileSync(authStoragePath,'utf8');
  const oldSource=source.replace('AESSealedData.fromCombined(sealedBytes(stored.slice(PREFIX.length)))',
    'AESSealedData.fromCombined(stored.slice(PREFIX.length))');
  assert.notEqual(oldSource, source, 'The baseline must exercise the former string-based read');
  const oldReader=setup({records:writer.records,secrets:writer.secrets,source:oldSource});
  await assert.rejects(()=>oldReader.storage.getItem('auth-a'), /requires Uint8Array/);
  assert.equal(oldReader.diagnostic(),'auth-failed-sealed-data');
  const updatedReader=setup({records:writer.records,secrets:writer.secrets});
  assert.equal(await updatedReader.storage.getItem('auth-a'),value);
  assert.equal(updatedReader.diagnostic(),'auth-ready');
  assert.equal(writer.records.get('auth-a'),ciphertext);
  assert.deepEqual([...writer.secrets.entries()],savedKeys);
});

test('Invalid stored key or base64 does not erase or replace the encrypted session', async()=>{
  const s=setup();await s.storage.setItem('auth-a','synthetic-session');
  const ciphertext=s.records.get('auth-a');const savedKeys=[...s.secrets.entries()];
  const keyName=savedKeys[0][0];
  s.secrets.set(keyName,'abcd');
  await assert.rejects(()=>s.storage.getItem('auth-a'),/Invalid AES key length/);
  assert.equal(s.diagnostic(),'auth-failed-key-import');
  assert.equal(s.records.get('auth-a'),ciphertext);assert.equal(s.secrets.get(keyName),'abcd');
  s.secrets.set(keyName,savedKeys[0][1]);
  const malformed='photosync-encrypted-auth-v1:!invalid-base64!';s.records.set('auth-a',malformed);
  await assert.rejects(()=>s.storage.getItem('auth-a'));
  assert.equal(s.diagnostic(),'auth-failed-sealed-data');
  assert.equal(s.records.get('auth-a'),malformed);assert.deepEqual([...s.secrets.entries()],savedKeys);
  s.records.set('auth-a',ciphertext);
  assert.equal(await s.storage.getItem('auth-a'),'synthetic-session');
});
test('Large Unicode login sessions persist only as authenticated ciphertext', async()=>{
  const s=setup();const value=JSON.stringify({access_token:'sensitive-access',refresh_token:'sensitive-refresh',user:{name:'😀José'.repeat(1500)}});
  await s.storage.setItem('auth-a',value);
  assert(!s.records.get('auth-a').includes('sensitive'));assert(s.records.get('auth-a').startsWith('photosync-encrypted-auth-v1:'));
  assert.equal(await s.storage.getItem('auth-a'),value); assert.equal([...s.secrets.values()][0].length,64);
  const first=s.records.get('auth-a');await s.storage.setItem('auth-a',value);assert.notEqual(first,s.records.get('auth-a'));
});
test('Legacy plaintext migrates before being returned and sign-out erases its key', async()=>{
  const s=setup();s.records.set('auth-a','legacy-private-session');
  assert.equal(await s.storage.getItem('auth-a'),'legacy-private-session');
  assert(!s.records.get('auth-a').includes('legacy-private-session'));
  await s.storage.removeItem('auth-a');assert.equal(s.records.size,0);assert.equal(s.secrets.size,0);
});
test('Keystore errors never create a new plaintext fallback', async()=>{
  const s=setup();s.failWrites();await assert.rejects(()=>s.storage.setItem('auth-a','private-session'),/Keystore unavailable/);
  assert.equal(s.records.size,0);
});
test('Lost keys and tampered ciphertext cannot restore a session', async()=>{
  const s=setup();await s.storage.setItem('auth-a','private-session');
  const value=s.records.get('auth-a');s.records.set('auth-a',value.slice(0,-5)+'AAAAA');
  await assert.rejects(()=>s.storage.getItem('auth-a'));
  assert.equal(s.diagnostic(),'auth-failed-decrypt');
  assert.equal(s.records.size,1,'diagnostics must preserve the failed encrypted record');
  s.secrets.clear();assert.equal(await s.storage.getItem('auth-a'),null);assert.equal(s.records.size,0);
});
test('Native storage diagnostics identify a pending read without retaining session data', async()=>{
  let finish;
  const s=setup({localRead:()=>new Promise(resolve=>{finish=resolve;})});
  assert.equal(s.diagnostic(),'auth-idle');
  const read=s.storage.getItem('private-session-key');
  await Promise.resolve();await Promise.resolve();
  assert.equal(s.diagnostic(),'auth-local-read');
  assert.equal(s.records.size,0);assert.equal(s.secrets.size,0);
  finish(null);assert.equal(await read,null);assert.equal(s.diagnostic(),'auth-ready');
});
test('Migration and a simultaneous logout cannot resurrect a session', async()=>{
  const s=setup();s.records.set('auth-a','legacy-private-session');
  await Promise.all([s.storage.getItem('auth-a'),s.storage.removeItem('auth-a')]);
  assert.equal(await s.storage.getItem('auth-a'),null);assert.equal(s.secrets.size,0);
});
