# SSH 终端

在 DSH 里直接开 SSH 终端。支持密码和私钥两种登录方式：密码在终端里输入，私钥保存在 DSH credentials。

## 它能做什么

- 连**本机**（`127.0.0.1:22`）、**局域网主机**、**任何开了 SSH 的公网服务器**
- 密码**只在终端里输入一次**，用完即弃，不写盘
- 私钥保存在 DSH credentials，不写插件数据目录，也不回传浏览器；保存后显示公钥和 SHA256 指纹
- 会话由 Host 持有。浏览器切后台、刷新页面只断开显示连接，SSH 会话继续活着，回来重新 attach 不用再输密码
- 终端基于 xterm.js 6，支持颜色、`vim`、`htop`、中文、选中复制、bracketed paste、鼠标和多标签
- 每个 DSH 会话的标题栏有 SSH 入口，右侧打开独立 SSH 标签，和 DSH 自带终端并存
- 左侧面板和右侧标签各自维护会话；同一主机在两边打开是两条独立 Host 会话

## 为什么能绕过 NoNewPrivileges

SSH 是**网络连接**，不是子进程。`NoNewPrivileges` 只约束本进程派生的子进程，管不到「连到另一台机器后，那台机器按你给的账号授权」。

所以：用 `root` 账号连 `127.0.0.1:22`，进去就是 root。

## 怎么用

1. 点侧栏的 **SSH** 图标
2. 点「+ 新建」，填地址、端口、用户名，选择认证方式：
   - **密码**：不用填密码，连接后终端提示 `user@host's password:`，输入即可。
   - **私钥**：粘贴 OpenSSH / RSA/EC PEM / PPK v2 私钥，保存到 DSH credentials。
3. 点主机名打开终端；密码方式输密码，私钥方式直接认证。
4. 编辑私钥主机时可以查看并复制公钥和 SHA256 指纹，加到目标机 `authorized_keys`。

密码输错会自动再问一次，最多 3 次。公钥失败不会自动回退密码。

也可以点某个 DSH 会话标题栏的 **SSH** 按钮，在右侧打开该会话自己的 SSH 标签，和 DSH 自带终端并存。

## 安全

- **主机指纹校验**：首次连接显示指纹让你确认；之后指纹变了会阻断并要求显式确认
- **密码不落盘**：只在内存里停到认证完成，不进日志
- **私钥不落插件目录**：存在 `$DSH_HOME/.credentials.yaml` 的 grant record，客户端只拿到公钥和指纹
- **会话绑定 attach token**：浏览器用一次性 token 重新接上 Host 的会话，token 存在 `sessionStorage`
- 主机列表存 `$DSH_HOME/dsh-ssh-console/hosts.json`（0600），只有地址/端口/用户名/认证方式/公钥元数据

## 配置

`cordis.patch.yml`：

```yaml
- id: ssh-console
  config:
    readyTimeoutMs: 300000      # 连接超时，默认 5 分钟，要留足输密码的时间
    maxPasswordAttempts: 3     # 最多输错几次
    idleTimeoutMinutes: 30     # 空闲多久自动断开，0 表示不断开
    detachGraceMinutes: 5      # 浏览器断开后保留会话多久，0 表示立刻关闭
    maxSessions: 8             # 同时存在的 SSH 会话上限
    scrollback: 2000           # Host 侧保留的 scrollback 行数
    ringMaxBytes: 524288       # 输出 ring 的字节上限
```

## 当前限制

- 私钥暂不支持 passphrase；PKCS#8、PPK v3 需要先转成 OpenSSH
- 不支持 keyboard-interactive / 2FA
- 没有 SFTP 文件传输
- iOS 软键盘的布局仍建议实机确认；快捷键条已移到终端上方，点按钮不会抢 xterm 的焦点
- `^V` 读不到剪贴板时会打开真实输入框，长按输入框即可用系统粘贴
