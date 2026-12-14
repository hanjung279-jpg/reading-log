#!/usr/bin/env python3
"""독서 기록장 · 한 파일 HTML 로 묶기

app/src/main/assets 의 앱(index.html + css + js + vendor)을
CSS·JS·WASM 까지 모두 안에 넣은 HTML 한 장으로 만듭니다.

  python3 tools/build-standalone.py --out ../../downloads/독서기록장_바코드완성.html

- html5-qrcode · ZXing-WASM(wasm base64) · SheetJS 가 모두 파일 안에 들어가므로
  인터넷이나 같은 폴더의 다른 파일 없이 열립니다(외부 CDN 없음).
- 사진 바코드 인식과 ISBN 직접 입력은 파일을 직접 열어도(file://) 동작하고,
  실시간 카메라는 HTTPS 주소(또는 localhost)로 열 때 동작합니다.
"""
import argparse
import base64
import re
from pathlib import Path

WASM_NAME = 'zxing_reader.wasm'


def escape_script(text: str) -> str:
    """인라인 스크립트 안에서 </script> 가 태그로 읽히지 않게 합니다."""
    return re.sub(r'</(script)', r'<\\/\1', text, flags=re.I)


def build(assets: Path, out: Path) -> dict:
    index = (assets / 'index.html').read_text(encoding='utf-8')

    css_path = assets / 'css/app.css'
    css = css_path.read_text(encoding='utf-8')
    index, n_css = re.subn(
        r'<link rel="stylesheet" href="css/app\.css">',
        lambda m: '<style>\n' + css + '\n</style>',
        index,
        count=1,
    )

    wasm = assets / 'vendor' / WASM_NAME
    wasm_b64 = base64.b64encode(wasm.read_bytes()).decode('ascii')
    wasm_tag = ('<script>/* ZXing-WASM(%s)을 파일 안에 넣었습니다. 외부 파일·인터넷이 필요 없습니다. */\n'
                'window.__ZXING_WASM_BASE64="%s";</script>\n') % (WASM_NAME, wasm_b64)

    inlined = []
    scripts = list(re.finditer(r'<script src="([^"]+)"></script>', index))
    if not scripts:
        raise SystemExit('index.html 에서 <script src="..."> 를 찾지 못했습니다.')

    pieces = []
    cursor = 0
    for match in scripts:
        pieces.append(index[cursor:match.start()])
        rel = match.group(1)
        body = (assets / rel).read_text(encoding='utf-8')
        # wasm 을 쓰는 스크립트(scanner.js) 바로 앞에 wasm 본문을 넣습니다.
        if rel.endswith('scanner.js'):
            pieces.append(wasm_tag)
        pieces.append('<script>/* %s */\n%s\n</script>' % (rel, escape_script(body)))
        inlined.append((rel, len(body)))
        cursor = match.end()
    pieces.append(index[cursor:])
    html = ''.join(pieces)

    html = html.replace('<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">',
                        '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n'
                        '<!-- 독서 기록장 · 바코드 완성본(한 파일) · v1.3.1 -->')

    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding='utf-8')

    remaining = re.findall(r'<script src="([^"]+)"', html)
    remaining_css = re.findall(r'<link rel="stylesheet" href="([^"]+)"', html)
    return {
        'out': str(out),
        'bytes': out.stat().st_size,
        'css_inlined': n_css,
        'scripts': inlined,
        'remaining_script_src': remaining,
        'remaining_css_href': remaining_css,
    }


def main():
    here = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(description='독서 기록장을 HTML 한 파일로 묶습니다.')
    parser.add_argument('--assets', default=str(here.parent / 'app/src/main/assets'))
    parser.add_argument('--out', required=True)
    args = parser.parse_args()

    result = build(Path(args.assets), Path(args.out))
    print('만들었습니다: %s (%s bytes)' % (result['out'], format(result['bytes'], ',')))
    print('  CSS 인라인: %d' % result['css_inlined'])
    for rel, size in result['scripts']:
        print('  스크립트 인라인: %-32s %s bytes' % (rel, format(size, ',')))
    if result['remaining_script_src'] or result['remaining_css_href']:
        print('  남은 외부 참조:', result['remaining_script_src'], result['remaining_css_href'])
    else:
        print('  남은 외부 스크립트/CSS 참조 없음(한 파일로 완결)')


if __name__ == '__main__':
    main()
