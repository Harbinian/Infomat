# 实操课｜忘了填缩写，电脑却报了一屏错

同事想查一个英文缩写，还没填就按了回车。屏幕上一大串英文，他以为软件坏了。你请 AI 帮忙，想让电脑提醒他补上漏填的内容。

**你只要在同一个对话里，按顺序把下面三段话发给能打开本库的 AI。** 每次等它做完，看看结果再发下一段。你不用写代码，也不用自己找文件。

## 第一步　让它把同事遇到的事再做一遍

> 请打开本库的 `training/ai-development/workshop.md`，照末尾“想自己动手再看这里”的前两步，在电脑的临时文件夹里准备一份旧版查询工具和练习词表。你记好位置，后面一直用这一份。先别修。分别试试忘了填、填小写 tst、填 XYZ。把三次屏幕上实际看到的结果摘给我看，每条用一句中文解释。只在新建的练习文件夹里写文件，别动项目原件，不用真实资料，不启动服务。

**先看第一条。** 要能看到原来那一屏报错里的几个字，比如 `TypeError`。另两次应该一次查得到，一次查不到。

如果 AI 说“现在就能提醒了”，就告诉它“你可能试了今天的版本。请用教程里的旧版再试一次。没有实际跑过，就告诉我卡在哪一步。”

## 第二步　把你要的改法讲清楚

> 请派一个子智能体改练习副本。忘了填，就按教程里的样子显示一行用法，让人知道该把缩写填在哪里。填了但查不到，仍然说查不到。原来能查到的还要能查到。只改漏填这一处，别改词表和检查题。改完先把漏填时的新提示原样给我看，再用一句话说它是什么意思。

这时应该只剩一行 `Usage: node scripts/glossary.mjs --abbr <ABBR>`。最后的 `<ABBR>` 就是要填缩写的地方。比如把它换成 `tst`，就能查这份练习词表里的那一项。

如果 AI 把报错藏起来，屏幕一片空白，或者显示“查不到”，就让它重做。**人还没填，怎么知道查不到？**

## 第三步　换一个 AI 再试一遍

> 请另派一个没参与修改的子智能体，用原来的三道题检查改好的副本，再亲自查这三次，别改任何文件。用第一步记下的旧结果和刚刚看到的新结果做张对照表。你再比较留着没改的原件和练习副本，告诉我有没有顺手改别的东西。

你照这张表看。**只有第一行应该变。**

| 同事怎么做 | 原来看见什么 | 改完该看见什么 |
| --- | --- | --- |
| 忘了填就按回车 | 一长串英文报错 | 一行用法，末尾留出填缩写的位置 |
| 用小写查 `tst` | 查到 `TST`，全称是 `Trial Sample Term` | 还能查到同一条 |
| 查词表里没有的 `XYZ` | 提示找不到 `XYZ` | 仍提示找不到 `XYZ` |

如果只收到一句“测试通过”，就追问这一句。

> 同事忘了填时，改之前和改之后屏幕上各写了什么？请把两次原话摆在一起。

到这里你已经能判断这次练习有没有做对。只试了练习副本里的三种情况，没改大家平常用的工具。

## 想自己动手再看这里

2026-12-17 编写，历史记录查到 `ba26df58`。2026-05-27 的 `8d129745` 增加了术语查询脚本，同日的 `b995145c` 补上漏填时的提示。本课用前一版做练习。情景、对话、词表和检查题为教学设计。

### 一、准备一份旧版副本

从 Infomat 仓库根目录打开 **PowerShell 7.4 或更高版本**，在同一个窗口依次运行各段命令。这里用到新版 PowerShell 对外部命令输出的原样保存。先检查工具和历史记录。

```powershell
$PSVersionTable.PSVersion
git --version
node --version
git show --no-patch --format="%h %s" 8d129745 b995145c
```

要看到版本号和两条提交标题。若 Git 找不到旧提交，需要换用包含这段历史的本地仓库。课程用 Node.js 24 验证，无需安装项目依赖。

```powershell
$lab = Join-Path ([IO.Path]::GetTempPath()) ("infomat-abbr-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path "$lab/scripts", "$lab/docs" | Out-Null
$original = "$lab/original.mjs"
$copy = "$lab/scripts/glossary.mjs"
git show "8d129745:scripts/glossary.mjs" > $original
if ($LASTEXITCODE -ne 0) { throw "Cannot export the historical script" }
Copy-Item -LiteralPath $original -Destination $copy
@'
## 附录：缩写速查表
| TST | Trial Sample Term | Exercise |
'@ | Set-Content -LiteralPath "$lab/docs/glossary.md" -Encoding utf8NoBOM
Write-Output $lab
```

最后打印的是本次练习的文件夹。后续命令会自动找到它。旧脚本从上一级目录查找 `docs/glossary.md`，所以这里先给它准备了一张只含 `TST` 的虚构词表。查询时始终运行 `$copy`，留在外层的 `$original` 只用来比较文件内容。

### 二、先试旧版

把下面这段固定的检查交给自己的终端。它会在练习目录生成一个检查文件，分别核对每次查询的退出码、正常结果和出错提示。看不懂代码也可以先看它最后打印的三行。

```powershell
@'
const { spawnSync } = require('node:child_process')
const file = require('node:path').join(__dirname, 'scripts', 'glossary.mjs')
const cases = [
  ['missing', [], 1, '', 'Usage: node scripts/glossary.mjs --abbr <ABBR>'],
  ['known', ['tst'], 0, 'TST: Trial Sample Term  (Exercise)', ''],
  ['unknown', ['XYZ'], 0, 'Abbreviation "XYZ" not found.', '']
]
for (const [name, args, code, out, err] of cases) {
  const r = spawnSync(process.execPath, [file, '--abbr', ...args], { encoding: 'utf8' })
  if (r.error) throw r.error
  const line = s => s ? s + '\n' : ''
  const ok = r.status === code && r.stdout === line(out) && r.stderr === line(err)
  console.log(ok ? 'PASS' : 'FAIL', name, 'exit', r.status)
  if (!ok) process.exitCode = 1
}
'@ | Set-Content -LiteralPath "$lab/check.cjs" -Encoding utf8NoBOM
node "$lab/check.cjs"
$LASTEXITCODE
```

旧版应得到下列结果。最后那个单独的 `1` 是检查程序的退出码，表示还有题没答对。

```text
FAIL missing exit 1
PASS known exit 0
PASS unknown exit 0
1
```

再单独看漏填时屏幕上有什么。

```powershell
node $copy --abbr
$LASTEXITCODE
```

会看到 `TypeError` 和 `toUpperCase`，退出码仍为 `1`。旧脚本试图把第二个参数转成大写，漏填时这个位置没有值。**第一题失败在提示文字，退出码从一开始就符合约定。** 如果三题都失败，先检查临时文件位置和词表标题。如果旧版已经全通过，先核对是否取了 `8d129745`。

### 三、参考答案

只改临时副本。用 `Write-Output $copy` 查看文件位置，在编辑器里打开这个文件。如果 AI 已经改过了，直接做下面的检查。

在 `if (args[0] === '--abbr') {` 内，紧挨着 `const abbr = args[1].toUpperCase();` 的上方插入这一行。

```js
  if (!args[1]) { console.error('Usage: node scripts/glossary.mjs --abbr <ABBR>'); process.exit(1); }
```

再跑一次“二、先试旧版”里的第一段命令，让程序按原题重新打分。预期看到下列结果。

```text
PASS missing exit 1
PASS known exit 0
PASS unknown exit 0
0
```

### 四、核对到底改了哪一行

```powershell
git -c core.autocrlf=false --no-pager diff --no-index -- $original $copy
$LASTEXITCODE
git --no-pager diff 8d129745 b995145c -- scripts/glossary.mjs
```

第一条命令只比较两个临时文件。采用参考答案时，应只多出那个提前判断。这里 Git 返回 `1` 表示两个文件有差异。最后一条命令给出历史上的真实改动，还包含文件缺失处理和帮助文本修订。它们超出了这节课约定的范围，不能据此要求实现者把整份脚本换成新版。

### 五、为什么旧版和修好的版本都返回 1？

程序结束时，会给调用它的程序留一个数字，叫退出码。旧版漏填时出错中断，返回 1。改好后，它提醒你补填，这次查询依然没能完成，也返回 1。只看这个数字，分不出两种情况。

检查程序还要看文字发到了哪里。正常结果送到“标准输出”，提示漏填的那句话送到“标准错误”。如果把参考答案里的 `console.error` 改成 `console.log`，你在屏幕上看见的字完全一样，第一题却会重新失败。下一个程序可能把这句提醒当成查出来的词条。

三题都答对时，**检查程序**最后返回 0。它表示这三种情况都符合约定。
