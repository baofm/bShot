import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'

// An actual executable fixture exercises stdin, cancellation and process errors.
// It never accesses the network and labels every successful result as simulated.
export async function prepareTranslationFixture(root) {
  const output = join(root, 'fixture-translation')
  await mkdir(output, { recursive: true })
  const source = join(root, 'translation-fixture.rs'), executable = 'translation-fixture.exe'
  await writeFile(source, `use std::{io::Read,fs,time::Duration};
fn main(){
 let mut request=String::new();std::io::stdin().read_to_string(&mut request).unwrap();
 fs::write("worker.pid",std::process::id().to_string()).unwrap();
 let response=std::env::args_os().nth(2).unwrap();
 if request.contains("fixture-slow"){std::thread::sleep(Duration::from_secs(60));}
 if request.contains("fixture-crash"){std::process::exit(7);}
 if request.contains("fixture-invalid"){fs::write(response,b"bad json").unwrap();return;}
 if request.contains("fixture-oversize"){fs::write(response,vec![b'x';1048577]).unwrap();return;}
 if request.contains("fixture-error"){fs::write(response,br#"{"protocolVersion":2,"error":"fixture service error"}"#).unwrap();return;}
 let good=request.contains("fixture-secret-selected")&&!request.contains("test-baidu-secret")&&!request.contains("test-youdao-secret");
 fs::write(response,if good {r#"{"protocolVersion":2,"text":"模拟译文：插件已收到自己的凭据","detectedLanguage":"en"}"#}else{r#"{"protocolVersion":2,"error":"fixture credentials not isolated"}"#}).unwrap();
}`)
  const result = spawnSync('rustc', ['--edition=2024', source, '-o', join(output, executable)], { windowsHide: true, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  await writeFile(join(output, 'settings.html'), '<!doctype html><title>Fixture settings</title><p>Fixture settings</p>')
  const html = `<!doctype html><html><meta charset="utf-8"><title>第三方自己的窗口</title><body><h1 id="custom-ui">第三方自己的窗口</h1><p id="source"></p><button id="run">执行测试插件</button><pre id="result"></pre><script>
  let text='',serial=0;document.getElementById('run').onclick=()=>parent.postMessage({channel:'bshot-translation',type:'translate',requestId:String(++serial),text,source:'auto',target:'zh-CN'},'*');
  addEventListener('message',e=>{if(e.source!==parent||e.data?.channel!=='bshot-translation')return;const m=e.data;if(m.type==='init'&&!m.loading){text=m.text;document.getElementById('source').textContent=text;}if(m.type==='response')document.getElementById('result').textContent=m.error||m.result?.text||'';});
  addEventListener('keydown',e=>{if(e.key==='Escape')parent.postMessage({channel:'bshot-translation',type:'close',requestId:String(++serial)},'*')});
  parent.postMessage({channel:'bshot-translation',type:'ready'},'*');
  </script></body></html>`
  await writeFile(join(output, 'translation.html'), html)
  const manifest = { protocolVersion: 2, kind: 'translation', id: 'fixture-translation', name: '测试翻译插件', version: '1.0.0', platform: 'windows-x86_64', executable,
    files: [executable, 'settings.html', 'translation.html'], offline: true, window: { page: 'translation.html', width: 520, height: 440, minWidth: 360, minHeight: 300 }, settings: { page: 'settings.html', secretFields: ['secret'], requiredFields: ['appId', 'secret'] } }
  await writeFile(join(output, 'plugin.json'), JSON.stringify(manifest))
  return { output, manifest }
}
