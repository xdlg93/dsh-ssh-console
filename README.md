# dsh-ssh-console

在 DeepSeek Harness（DSH）网页里直接打开 SSH 终端。

连接本机、局域网主机或任何开放 SSH 的公网服务器，登录密码在终端里输入，和平时用 `ssh` 命令一样。

## 为什么需要它

DSH 的右侧终端是 `dsh-web` 进程的子进程。当服务以 `NoNewPrivileges=true` 运行时，终端里任何进程都无法提权，`sudo` 会直接报错：

```
sudo: The "no new privileges" flag is set, which prevents sudo from running as root.
```

SSH 不受这个限制——它是**网络连接**，不是子进程派生。目标机按你给的账号授权，`NoNewPrivileges` 管不到连接的另一头。

## 使用

1. 侧栏点 **SSH** 图标
2. 点 **+** 新建主机，填地址、端口、用户名（不需要填密码）
3. 点主机名打开终端，终端里会出现 `user@host's password:`
4. 输入密码回车即可登录

首次连接会要求确认主机指纹，确认后写入 `known_hosts.json`。之后指纹不匹配会直接阻断。

也可以点某个 DSH 会话标题栏的 **SSH** 按钮，在右侧打开该会话自己的 SSH 标签。右侧标签和 DSH 自带终端并存，左侧插件面板不受影响。

## 功能

- 密码登录和私钥登录；密码**不落盘**，认证完成即丢弃
- 私钥保存在 DSH credentials，不写插件数据目录，也不回传浏览器
- 保存私钥后显示公钥和 SHA256 指纹，可复制到目标机 `authorized_keys`
- 主机指纹校验（防中间人）
- 多标签；同一主机复用会话，不同主机各自独立，切换不重连
- 离开插件页、切后台、刷新页面后，标签和 SSH 会话都还在，重新 attach 不用再输密码
- 会话由 Host 持有，浏览器断开只 detach；默认保留 5 分钟
- 空闲 30 分钟自动断开，只把按键算作活动
- 终端配色跟随 DSH 明暗主题
- 终端基于 xterm.js 6，支持颜色、`vim`、`htop`、中文、选中复制、bracketed paste 和鼠标
- 主机列表可收起，悬停可编辑/删除
- 每个 DSH 会话标题栏有 SSH 入口，右侧打开独立 SSH 标签，和 DSH 自带终端并存
- 左侧面板和右侧标签各自维护会话；同一主机在两边打开是两条独立 Host 会话
- 触摸设备点快捷键按钮不会抢走 xterm 的焦点；`^V` 读不到剪贴板时会打开真实输入框兜底

## 安装

```bash
# 在 DSH 的 Plugins 页面选择「Add plugin」，指向本目录
# 或使用 plugin_manager 安装本地目录
```

安装后需重启 `dsh-web` 让 Host 端生效（Client 端支持热更新）。

## 配置

`cordis.patch.yml`：

```yaml
- id: ssh-console
  config:
    readyTimeoutMs: 300000      # 连接超时，默认 5 分钟，要留足输密码的时间
    maxPasswordAttempts: 3     # 最多输错几次密码
    idleTimeoutMinutes: 30     # 空闲多久自动断开，0 表示不断开
    detachGraceMinutes: 5      # 浏览器断开后保留会话多久，0 表示立刻关闭
    maxSessions: 8             # 同时存在的 SSH 会话上限
    scrollback: 2000           # Host 侧终端保留的 scrollback 行数
    ringMaxBytes: 524288       # 输出 ring 的字节上限
    dataDir: ''                # 主机列表目录，留空用 $DSH_HOME/dsh-ssh-console
```

## 数据存放

```
$DSH_HOME/dsh-ssh-console/
├── hosts.json         # 地址/端口/用户名/认证方式/公钥元数据
└── known_hosts.json   # 已信任的主机指纹

$DSH_HOME/.credentials.yaml  # 私钥保存在 DSH credentials 的 grant record
```

目录权限 `0700`，文件 `0600`。`hosts.json` 和 `known_hosts.json` **不含密码或私钥**；私钥只在 DSH 的凭据存储里。

## 已知限制

- 私钥暂不支持 passphrase；PKCS#8、PPK v3 需要先转成 OpenSSH
- 不支持 keyboard-interactive / 2FA
- 没有 SFTP 文件传输
- iOS 软键盘的布局仍建议实机确认；快捷键条已移到终端上方，`^V` 使用 xterm 的 paste
- `^V` 依赖浏览器剪贴板权限；被拒绝时会打开「粘贴到终端」输入框，可长按输入框使用系统粘贴
- 真实 iPhone Air Safari 的软键盘和系统粘贴菜单仍建议实机确认

## 开发

前端源码在 `src/client/`，根目录的 `client.js` 是构建产物。

```bash
# 构建 client.js
npm run build

# 单元测试（Host + 构建）
npm test

# 起一个独立测试服务器（不依赖 DSH）
node test/dev-server.mjs

# 语法检查
node --check client.js && node --check index.js
```

## 许可

MIT
