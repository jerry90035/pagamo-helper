#!/usr/bin/env python3
"""組裝 src/*.js 成單一 userscript：pagamo-helper.user.js
用法：python3 build.py [輸出路徑]
- 00-header.js 放在 IIFE 外面（userscript 標頭）
- 其他檔案依檔名排序串接在 IIFE 裡
- 移除 `if (typeof module !== 'undefined') module.exports = ...;` 這種 Node 測試用的行
- 檢查 src 裡不可出現的字眼
"""
import glob, os, re, sys

ROOT = os.path.dirname(os.path.abspath(__file__))
OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, 'pagamo-helper.user.js')
FORBIDDEN = re.compile(r'自動點|auto.?click|native.?click|isTrusted|playwright|submitSuggested', re.I)

files = sorted(glob.glob(os.path.join(ROOT, 'src', '*.js')))
header = ''
body = []
bad = []
for f in files:
    s = open(f, encoding='utf-8').read()
    for i, line in enumerate(s.split('\n'), 1):
        if FORBIDDEN.search(line):
            bad.append('%s:%d: %s' % (os.path.basename(f), i, line.strip()[:100]))
    s = re.sub(r"^\s*if \(typeof module !== 'undefined'\) module\.exports = [^\n]*\n?", '', s, flags=re.M)
    if os.path.basename(f).startswith('00-'):
        header = s.rstrip() + '\n'
    else:
        body.append('// ===== %s =====\n%s' % (os.path.basename(f), s.rstrip()))
if bad:
    print('禁止字眼：\n' + '\n'.join(bad)); sys.exit(1)
out = header + '\n(() => {\n  \'use strict\';\n  if (window.__pg4) { try { window.__pg4.shutdown(); } catch (e) {} }\n  const PG = {};\n' + '\n\n'.join(body) + '\n\n  if (typeof PG.boot === \'function\') PG.boot();\n})();\n'
os.makedirs(os.path.dirname(OUT), exist_ok=True)
open(OUT, 'w', encoding='utf-8').write(out)
print('ok', OUT, len(out), 'chars,', len(files), 'files')
