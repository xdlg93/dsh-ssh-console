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

## 功能

- 密码登录，密码**不落盘**，认证完成即丢弃
- 主机指纹校验（防中间人）
- 多标签；同一主机复用会话，不同主机各自独立，切换不重连
- 离开插件页、切后台、刷新页面后，标签和 SSH 会话都还在，重新 attach 不用再输密码
- 会话由 Host 持有，浏览器断开只 detach；默认保留 5 分钟
- 空闲 30 分钟自动断开，只把按键算作活动
- 终端配色跟随 DSH 明暗主题
- 终端支持颜色、`vim`、`htop`、中文、复制粘贴
- 主机列表可收起，悬停可编辑/删除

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
├── hosts.json         # 主机列表（只有地址/端口/用户名）
└── known_hosts.json   # 已信任的主机指纹
```

目录权限 `0700`，文件 `0600`。**不含任何密码。**

## 已知限制

- 只支持密码登录，私钥登录尚未实现
- 没有 SFTP 文件传输
- 终端渲染器是自己实现的（DSH 插件模块表里拿不到 xterm），覆盖常用 ANSI 能力但非完整 VT100 实现
- **iOS 上键盘反复弹出/收起后，终端与键盘之间可能出现空白**。桌面端不复现，
  疑为 `visualViewport.height` 在 iOS 上更新不及时。已尝试的修法见
  `docs/releases/v0.1.2.md` 的「已知问题」。
- iOS 上「粘贴」按钮（`^V`）依赖 `navigator.clipboard.readText()`，
  部分版本会静默返回空字符串。可改用系统键盘的粘贴。

## 开发

```bash
# 起一个独立测试服务器（不依赖 DSH）
node test/dev-server.mjs

# 语法检查
node --check client.js && node --check index.js
```

## 许可

MIT
