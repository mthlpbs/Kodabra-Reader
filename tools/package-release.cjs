// Run from the extension root after building windows-shell/build-windows.ps1.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const JSZip = require('../lib/jszip.min.js');
const hash = data => crypto.createHash('sha256').update(data).digest();
const key = crypto.createPrivateKey(fs.readFileSync(process.argv[2] ||
  path.join(process.env.LOCALAPPDATA, 'KodabraSigning', 'KodabraReader.pem')));
const pub = crypto.createPublicKey(key).export({format:'der', type:'spki'});
const id = hash(pub).subarray(0, 16);
const extensionId = id.toString('hex').replace(/./g, x => String.fromCharCode(97 + parseInt(x, 16)));
if (!fs.readFileSync('windows-shell/kodabra-setup/setup_core.cpp', 'utf8').includes('kReleaseId[] = L"' + extensionId + '"'))
  throw Error('Signing key does not match the companion release ID');

// CRX3 length-delimited protobuf fields and little-endian header sizes.
function uint32(n) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(n);
  return bytes;
}
function varint(n) {
  const bytes = [];
  while (n > 127) {
    bytes.push((n & 127) | 128);
    n >>>= 7;
  }
  return Buffer.from([...bytes, n]);
}
function field(tag, data) {
  return Buffer.concat([varint(tag * 8 + 2), varint(data.length), data]);
}
function sign(zip) {
  const signed = field(1, id);
  const message = Buffer.concat([Buffer.from('CRX3 SignedData\0'), uint32(signed.length), signed, zip]);
  const sig = crypto.sign('sha256', message, key);
  const proof = Buffer.concat([field(1, pub), field(2, sig)]);
  const header = Buffer.concat([field(2, proof), field(10000, signed)]);
  return Buffer.concat([Buffer.from('Cr24'), uint32(3), uint32(header.length), header, zip]);
}

async function build() {
  const archive = new JSZip();
  const manifest = JSON.parse(fs.readFileSync('manifest.json', 'utf8'));
  // Keep the same ID when loading the extracted ZIP.
  manifest.key = pub.toString('base64');
  archive.file('manifest.json', JSON.stringify(manifest, null, 2));
  archive.file('background.js', fs.readFileSync('background.js'));
  function add(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes:true})) {
      const name = dir + '/' + entry.name;
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) add(name);
      else if (entry.isFile() && !/\.test\.js$|\.d\.ts$|\.(ps1|rs|pem|key|pfx|exe)$|^Cargo\.|^README\.md$/i.test(entry.name))
        archive.file(name, fs.readFileSync(name), {createFolders:false});
    }
  }
  for (const dir of ['content','icons','lib','offscreen','popup','shared','viewer','welcome']) add(dir);
  const setup = 'windows-shell/dist/KodabraReader-Setup';
  const installer = fs.readFileSync(setup + '.zip');
  const nested = await JSZip.loadAsync(installer, {checkCRC32:true});
  const binary = await nested.file('KodabraReader-Setup.exe').async('nodebuffer');
  if (!binary.equals(fs.readFileSync(setup + '.exe'))) throw Error('Rebuild companion ZIP first');
  const base = 'KodabraReader-' + manifest.version;
  const setupArchive = new JSZip();
  setupArchive.file(base + '.exe', binary);
  const setupZip = await setupArchive.generateAsync({type:'nodebuffer', compression:'DEFLATE'});
  archive.file(setup + '.zip', setupZip, {createFolders:false, compression:'STORE'});
  const zip = await archive.generateAsync({type:'nodebuffer', compression:'DEFLATE'});

  fs.mkdirSync('dist', {recursive:true});
  const sums = [];
  for (const [name, bytes] of [[base+'.zip', zip], [base+'.crx', sign(zip)], [base+'.exe', binary], ['KodabraReader-Setup.zip', setupZip]]) {
    fs.writeFileSync('dist/' + name, bytes);
    sums.push(hash(bytes).toString('hex') + '  ' + name);
  }
  fs.writeFileSync('dist/SHA256SUMS.txt', sums.join('\n') + '\n');
  console.log(base, extensionId, Object.keys(archive.files).length);
}
build().catch(error => { console.error(error); process.exitCode = 1; });
