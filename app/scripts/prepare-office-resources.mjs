// 只调用固定版本 DSH 的原样构建器；资源可随 App 搬走，不借用户的 Python 环境。
import { readFile, mkdir } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { preparePrimaryRuntime, smokePrimaryRuntime } from './dsh-primary-runtime/prepare.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// 固定版本构建器的官方 smoke 需要 office-skills/scripts/check_office.py（alpha.2 资源包自带）；
// rc.5 的官方 Office 技能包不再提供该脚本，缺少时改用同一 payload 上的文档往返校验。
function verifyOfficePayload(primaryRuntime, officeSkills) {
  const python = join(primaryRuntime, 'dependencies/python', process.platform === 'win32' ? 'python.exe' : 'bin/python3')
  if (!existsSync(python)) throw new Error('primary runtime 缺少 Python 解释器：' + python)
  const runtime = JSON.parse(readFileSync(join(primaryRuntime, 'runtime.json'), 'utf8'))
  const versions = runtime.pythonPackages
  const versionTuple = JSON.stringify(runtime.python.split('.').map(Number))
  const code = `import importlib.metadata
import json
import sys
from pathlib import Path
import tempfile

import numpy
import pandas
from PIL import Image
from docx import Document
from pptx import Presentation
from openpyxl import Workbook, load_workbook

assert list(sys.version_info[:3]) == ${versionTuple}, sys.version
versions = json.loads(${JSON.stringify(JSON.stringify(versions))})
declared = {name.lower().replace('_', '-') for name in versions}
installed = {distribution.metadata['Name'].lower().replace('_', '-') for distribution in importlib.metadata.distributions()} - {'pip'}
assert installed == declared, {'unexpected': sorted(installed - declared), 'missing': sorted(declared - installed)}
for name, expected in versions.items():
    actual = importlib.metadata.version(name)
    assert actual == expected, (name, actual, expected)

assert numpy.arange(4).sum() == 6
assert pandas.DataFrame({'n': [1, 2]}).n.sum() == 3

with tempfile.TemporaryDirectory(prefix='blueprint-office-verify-') as raw:
    root = Path(raw)
    Image.new('RGB', (8, 8), '#2878bc').save(root / 'a.png')
    with Image.open(root / 'a.png') as restored:
        assert restored.size == (8, 8)
    document = Document(); document.add_paragraph('42'); document.save(root / 'a.docx')
    assert Document(root / 'a.docx').paragraphs[0].text == '42'
    workbook = Workbook(); workbook.active['A1'] = 42; workbook.save(root / 'a.xlsx')
    assert load_workbook(root / 'a.xlsx').active['A1'].value == 42
    presentation = Presentation(); presentation.slides.add_slide(presentation.slide_layouts[6]); presentation.save(root / 'a.pptx')
    assert len(Presentation(root / 'a.pptx').slides) == 1
print('office-payload-ok')`
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/(?:KEY|SECRET|TOKEN|PASSWORD)/iu.test(name)))
  const options = { encoding: 'utf8', timeout: 120_000, env: environment }
  const output = execFileSync(python, ['-I', '-B', '-c', code], options)
  if (!output.includes('office-payload-ok')) throw new Error('Office payload 校验失败：' + output)
  execFileSync(python, ['-I', '-B', '-m', 'pip', 'check'], options)
  for (const name of ['office', 'office-docx', 'office-pptx', 'office-xlsx', 'office-render', 'office-export-pdf', 'office-recalculate']) {
    const skill = join(officeSkills, name, 'SKILL.md')
    if (!existsSync(skill)) throw new Error('缺少官方 Office 技能资源：' + skill)
  }
}

export async function prepareOfficeResources({ output = join(root, '.build/native-resources'), cache = join(root, '.build/official-resource-downloads'), verify = true } = {}) {
  const source = JSON.parse(await readFile(new URL('./dsh-primary-runtime/official-source.json', import.meta.url), 'utf8'))
  for (const [name, digest] of Object.entries(source.files)) {
    const bytes = await readFile(new URL('./dsh-primary-runtime/' + name, import.meta.url))
    if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('DSH 官方资源构建器已改变：' + name)
  }
  const target = ({ darwin: 'mac', linux: 'linux', win32: 'win' })[process.platform] + '-' + process.arch
  await mkdir(output, { recursive: true })
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  await preparePrimaryRuntime({ target, output, cache, version: manifest.version, pythonOnly: true })
  if (verify) {
    if (existsSync(join(output, 'office-skills/scripts/check_office.py'))) smokePrimaryRuntime(join(output, 'primary-runtime'))
    else {
      console.warn('官方 primary-runtime smoke 依赖 office-skills/scripts/check_office.py；当前 Office 技能包未提供，改用本地文档往返校验。')
      verifyOfficePayload(join(output, 'primary-runtime'), join(output, 'office-skills'))
    }
  }
  return { directory: output, target, officialCommit: source.commit }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareOfficeResources({ ...(process.argv[2] ? { output: resolve(process.argv[2]) } : {}) })
    .then(value => console.log(JSON.stringify(value)))
    .catch(error => { console.error(error); process.exitCode = 1 })
}
