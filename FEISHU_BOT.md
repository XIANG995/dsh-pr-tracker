# 飞书机器人创建与配置指南

> 适用场景：在 PR 追踪插件中开启飞书通知（`feishu.enabled: true`）。
> 插件通过 `lark-cli` 以机器人身份向**当前飞书用户**发送私聊消息，因此需要先创建并发布一个启用了机器人能力的飞书企业自建应用，再让 `lark-cli` 登录授权。

---

## 1. 整体流程

```mermaid
flowchart TD
    A["选择创建方式"] --> B["方式一：lark-cli 一键创建<br/>lark-cli config init --new"]
    A --> C["方式二：飞书开放平台手动创建"]
    C --> C1["创建企业自建应用"]
    C1 --> C2["获取 App ID / App Secret"]
    C2 --> C3["添加能力：机器人"]
    C3 --> C4["开通权限：im:message:send_as_bot"]
    C4 --> C5["设置可用范围"]
    C5 --> C6["创建版本并发布"]
    C6 --> D["把应用绑定到 lark-cli"]
    B --> E["登录当前飞书用户<br/>lark-cli auth login --domain im"]
    D --> E
    E --> F["检查登录状态<br/>lark-cli auth status"]
    F --> G["获取当前用户 open_id"]
    G --> H["在插件配置中开启飞书通知"]
    H --> I["发送测试消息验证"]
```

---

## 2. 方式一：使用 lark-cli 一键创建应用（推荐）

需要先安装 `lark-cli`，并确认版本可用：

```powershell
lark-cli --version
```

### 2.1 创建应用

执行：

```powershell
lark-cli config init --new --brand feishu
```

说明：

- `--new` 会直接进入创建新应用的流程，跳过模式选择。
- 命令会输出创建应用的验证链接，并等待你在浏览器中完成确认；完成后命令自动结束。
- `--brand feishu` 表示飞书国内版；如果使用 Lark 国际版，改为 `--brand lark`。
- 如果要保留已有应用配置，可以加 `--name <配置名>` 创建命名配置；日常使用默认配置即可。

在自动化/Agent 场景中，可以把命令放到后台运行，读取输出中的验证链接发给用户，待用户完成浏览器操作后再继续。

### 2.2 登录当前飞书用户

应用创建并绑定配置后，执行设备流授权登录：

```powershell
lark-cli auth login --domain im
```

按终端提示打开授权链接或扫描二维码，完成当前飞书用户的授权。

### 2.3 检查状态

```powershell
lark-cli auth status
```

需要确认：

- `identities.bot.status` 为 `ready`（机器人身份已就绪）
- `identities.user` 存在 `openId`（当前用户已登录，插件默认会通知这个用户）

如果机器人或用户身份不可用，检查应用是否已开启机器人能力、权限是否已开通以及版本是否已发布。

---

## 3. 方式二：在飞书开放平台手动创建应用

适合企业要求手动创建、审核应用，或需要复用已有应用的情况。

### 3.1 创建企业自建应用

1. 打开飞书开放平台，登录飞书账号。
2. 进入开发者后台，选择**创建企业自建应用**。
3. 填写应用名称、描述、图标等信息，确认创建。
4. 进入应用详情页，在**凭证与基础信息**中获取：
   - `App ID`
   - `App Secret`

> App Secret 属于敏感凭证：不要提交到代码仓库，不要写入文档或聊天记录。

### 3.2 添加机器人能力

1. 进入应用的**添加应用能力**页面。
2. 找到**机器人**能力并添加/开启。
3. 按需设置机器人的名称、头像等展示信息。

### 3.3 开通消息发送权限

进入**权限管理**，添加机器人发送消息所需权限：

| 权限标识                 | 用途                                                     |
| ------------------------ | -------------------------------------------------------- |
| `im:message:send_as_bot` | 以应用（机器人）身份发送消息，插件发送通知卡片需要该权限 |

说明：

- 插件默认使用 `bot` 身份发送私聊卡片，因此至少需要 `im:message:send_as_bot`。
- 如果后续让 `lark-cli` 登录用户身份时有额外权限提示，按提示在权限管理中补充开通。
- 权限修改后，需要重新创建并发布应用版本才会生效。

### 3.4 设置应用可用范围

在**可用范围/应用发布**相关设置中，把需要接收通知的飞书用户或部门加入应用可用范围。

如果机器人不在用户的可用范围内，向该用户发送私聊消息会失败。

### 3.5 发布应用版本

1. 进入**版本管理与发布**。
2. 创建新版本，填写版本说明。
3. 提交发布申请。
4. 等待企业管理员审核通过，确认版本状态为已发布/已生效。

机器人能力、权限和可用范围的修改都需要通过发布版本生效。

### 3.6 绑定应用到 lark-cli

在终端中执行：

```powershell
lark-cli config init
```

按提示选择使用已有应用，输入 `App ID` 和 `App Secret`。

也可以使用非交互参数：

```powershell
lark-cli config init --app-id <App ID> --app-secret-stdin --brand feishu
```

命令会等待从标准输入读取 App Secret，粘贴后回车即可。`--app-secret-stdin` 可以避免 App Secret 出现在进程列表中。

如果使用 Lark 国际版，将 `--brand` 设为 `lark`。

---

## 4. 登录并获取当前用户 open_id

绑定应用后，登录当前飞书用户：

```powershell
lark-cli auth login --domain im
```

完成浏览器授权后，查看状态：

```powershell
lark-cli auth status --json
```

重点关注：

```json
{
  "identities": {
    "bot": {
      "status": "ready",
      "available": true
    },
    "user": {
      "openId": "ou_xxxxxxxx",
      "userName": "当前用户"
    }
  }
}
```

- `identities.user.openId` 就是当前用户的 `open_id`，格式为 `ou_...`。
- PR 追踪插件默认 `feishu.recipient: current-user`，会自动读取当前 `lark-cli` 登录用户的 `open_id`，一般不需要手动填写。
- 如果需要固定接收人，可以在插件配置中设置 `feishu.userId`。
- 如果用户身份提示 `needs_refresh`，下一次调用时会自动刷新；如刷新失败，重新执行 `lark-cli auth login --domain im`。

---

## 5. 发送测试消息

在开启插件通知前，可以先用 `lark-cli` 直接发送一条测试消息验证机器人是否可用：

```powershell
lark-cli im +messages-send --as bot --user-id <当前用户 open_id> --text "hello from pr tracker"
```

说明：

- `--as bot` 表示以机器人身份发送。
- `--user-id` 填写当前用户的 `open_id`（`ou_...`）。
- 发送成功时命令会返回消息 `message_id` 等信息。
- 如果失败，先检查应用版本是否已发布、机器人是否有 `im:message:send_as_bot` 权限、目标用户是否在应用可用范围内。

---

## 6. 在 PR 追踪插件中开启飞书通知

在插件配置中设置：

```yaml
feishu:
  enabled: true
  recipient: current-user # 默认值：通知当前 lark-cli 登录用户
  identity: bot # 默认值：以机器人身份发送
  notifyPipeline: true # 流水线失败时通知
  notifyReview: true # 存在需修改检视意见时通知
  maxItems: 5
```

说明：

- `recipient: current-user` 时，插件会动态调用 `lark-cli auth status --json` 获取当前登录用户的 `open_id`。
- 如果配置了 `feishu.userId`，则固定发送给该 `open_id`。
- `feishu.enabled` 设为 `true` 后，插件在刷新 PR 和完成 Agent 分析后按规则检查是否需要发送通知。
- 通知发送完成后可在 PR 详情页查看最近发送时间和失败原因。

配置保存后重新加载插件或刷新 DSH 页面，再创建/刷新一个 PR 验证通知。

---

## 7. 权限与安全注意事项

- App Secret、用户 token 属于敏感信息，不要写入代码、提交到仓库或粘贴到公共文档中。
- 不要把实际 `App ID`、`open_id`、token 写进示例文档，文档中使用 `<App ID>`、`<open_id>` 等占位符即可。
- 应用修改权限、可用范围或机器人能力后，需要重新发布版本，否则配置可能不会生效。
- 插件只需要机器人发送权限即可发送通知；默认不要求以用户身份发送消息。
- 如果企业要求管理员审批，发布后需要等待管理员审核通过。
- 自动化场景下使用 `--app-secret-stdin` 输入 App Secret，避免凭证出现在命令行参数中。

---

## 8. 命令速查

| 操作               | 命令                                                                       |
| ------------------ | -------------------------------------------------------------------------- |
| 查看版本           | `lark-cli --version`                                                       |
| 一键创建新应用     | `lark-cli config init --new --brand feishu`                                |
| 绑定已有应用       | `lark-cli config init`                                                     |
| 非交互绑定已有应用 | `lark-cli config init --app-id <App ID> --app-secret-stdin --brand feishu` |
| 登录当前用户       | `lark-cli auth login --domain im`                                          |
| 查看登录状态       | `lark-cli auth status --json`                                              |
| 发送测试消息       | `lark-cli im +messages-send --as bot --user-id <open_id> --text "hello"`   |
