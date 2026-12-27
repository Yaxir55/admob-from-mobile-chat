// Downloads Google's public API descriptions into a temporary folder and runs the test against them.
const fs = require('fs'), os = require('os'), path = require('path'), { execFileSync } = require('child_process');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'admob-from-mobile-chat-'));
async function get(api, version) {
  const r = await fetch(`https://${api}.googleapis.com/$discovery/rest?version=${version}`);
  if (!r.ok) throw new Error(`${api} ${version}: HTTP ${r.status}`);
  const file = path.join(dir, `${api}-${version}.json`);
  fs.writeFileSync(file, await r.text());
  return file;
}
(async () => {
  const beta = await get('admob', 'v1beta'), alpha = await get('admob', 'v1alpha');
  execFileSync(process.execPath, [path.join(__dirname, 'admob.test.js'), beta, alpha], { stdio: 'inherit' });
})().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => fs.rmSync(dir, { recursive: true, force: true }));
