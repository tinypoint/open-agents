# Open Agents Kubernetes 改造技术方案（评审稿）

> 状态：已实施；真实 kind E2E 待 GitHub Actions 验证
> 基线提交：`cf865e94de7729751c747171785b6ce57e7b178c`
> 本阶段目标：在不改 Agent 产品行为的前提下，让 Open Agents 能以多副本方式运行在 Kubernetes，并验证故障转移和跨 Pod 会话续接。

## 1. 结论

Open Agents 可以迁移到 Kubernetes，但不是只补 Dockerfile 和 Deployment。当前代码的业务状态已经主要存入 PostgreSQL，天然具备多 Web 实例的基础；需要处理的四个真实阻塞点是：

1. Workflow 默认运行世界与 Vercel 部署绑定，需要切换到 PostgreSQL World。
2. Sandbox 工厂只支持 Vercel Sandbox，需要先明确混合部署还是完全自托管。
3. 数据库迁移绑定在 `pnpm build`，不适合镜像构建和多 Pod 发布。
4. 缺少容器健康检查、优雅退出、K8s 发布清单和跨 Pod 故障测试。

建议分成两个可独立验收的里程碑：

- **K8s-v1（本次推荐实施范围）**：Web/API/Workflow 多副本运行在 K8s；状态、队列、流数据均外置；Sandbox 暂时继续远程调用 Vercel Sandbox。目标是先验证 Agent 会话链路的多实例正确性。
- **K8s-v2（后续）**：新增 Kubernetes Sandbox Provider，把代码执行、文件系统、端口预览和快照能力迁入自建集群，彻底移除 Vercel 运行时依赖。

这条路线保留现有功能，且能把“Workflow 多实例”和“执行沙箱替换”两个高风险变量分开验证。

## 2. 当前代码事实

### 2.1 已经适合多副本的部分

- 用户、会话、聊天、消息和 `activeStreamId` 均存储在 PostgreSQL。
- 新工作流通过数据库 CAS 抢占聊天的 `activeStreamId`，同一聊天不会因为请求落到不同 Pod 就无条件启动两个活跃工作流。
- 流重连以 Workflow `runId + startIndex` 读取，不依赖发起请求的 Web 进程内存。
- Redis 限流已经使用共享 Redis；生产环境缺 Redis时会拒绝请求，而不是退回单机内存限流。
- Sandbox 已抽象出 `Sandbox` 接口，后续新增 Provider 不需要重写 Agent 工具层。

### 2.2 当前 Vercel/单部署绑定

- `next.config.ts` 使用 `withWorkflow`，但尚未安装或配置 `@workflow/world-postgres`。
- `packages/sandbox/factory.ts` 的状态联合类型只有 `{ type: "vercel" }`，工厂只会调用 `connectVercel()`。
- Vercel 登录、Vercel URL、Analytics 和 BotID 仍存在；其中认证和域名逻辑需要改成显式配置，Analytics 可选。
- 模型默认走 AI Gateway；K8s 必须显式提供 Gateway URL/API Key，不能依赖 Vercel OIDC 注入。
- `apps/web` 的 `build` 会先执行数据库迁移；镜像构建阶段不应连接生产数据库。
- 当前没有应用级 `/health/live`、`/health/ready`，也没有 Dockerfile、Helm Chart、PDB、HPA 或 NetworkPolicy。

## 3. K8s-v1 目标拓扑

```text
Client
  |
Ingress / Load Balancer (SSE, no buffering, long timeout)
  |
  +---------------- Open Agents Web Deployment ----------------+
  | Next.js Pod A  Next.js Pod B  ...  Next.js Pod N           |
  | API + Workflow HTTP routes + embedded Postgres World worker |
  +-------------------------------------------------------------+
        |                    |                    |
        |                    |                    +--> AI Gateway / model providers
        |                    +-----------------------> Redis (global rate limit/cache)
        +--------------------------------------------> PostgreSQL
                                                       - app database/schema
                                                       - workflow database/schema
        |
        +--------------------------------------------> Vercel Sandbox API (v1 only)
```

### 3.1 为什么 v1 不拆独立 Workflow Deployment

`@workflow/world-postgres` 是嵌入式 worker：每个应用进程会从 PostgreSQL/Graphile Worker 队列领取任务，并通过应用自身的 Workflow HTTP 路由执行。v1 先按它的原生运行模型部署，Web Pod 扩容时 worker 也同步扩容。

不在第一版臆造一个 SDK 当前没有正式支持的独立 worker 入口。若压测表明 Web 与 Workflow 必须独立扩缩，进入“大规模门槛”设计，而不是靠两个相同 Deployment 设置不同副本数伪装解耦。

### 3.2 PostgreSQL

生产环境只支持外置、高可用 PostgreSQL，不在 Helm Chart 内附带生产数据库。

- `POSTGRES_URL`：Open Agents 业务数据。
- `WORKFLOW_POSTGRES_URL`：Workflow event log、steps、hooks、stream chunks 和 Graphile Worker 队列。
- 两者建议使用同一个 PostgreSQL 集群中的不同 database/role；至少必须不同 schema 和最小权限账号。
- 连接池预算必须按 `Pod 数 × (业务连接池 + Workflow pool + LISTEN 连接)` 计算；前置 PgBouncer 时不能把需要 session 语义的 LISTEN 连接错误放入 transaction pooling。
- 生产备份同时覆盖业务库与 Workflow 库，否则恢复后会出现聊天记录与执行状态不一致。

### 3.3 Workflow World

与仓库当前版本严格对齐，首版固定：

```text
workflow=5.0.0-beta.5
@workflow/world-postgres=5.0.0-beta.5
WORKFLOW_TARGET_WORLD=@workflow/world-postgres
```

主要配置：

- `WORKFLOW_POSTGRES_URL`
- `WORKFLOW_POSTGRES_JOB_PREFIX=open-agents`
- `WORKFLOW_POSTGRES_WORKER_CONCURRENCY`
- `WORKFLOW_POSTGRES_MAX_POOL_SIZE`

不在改造时顺便升级 Workflow SDK。当前依赖是 beta，版本升级必须单独做兼容性验证。

### 3.4 Redis

K8s-v1 把 Redis 设为生产必需依赖：

- 全局用户/IP 限流必须跨 Pod 一致。
- 缓存和临时协调继续复用现有 Redis 适配。
- Redis 不承担 Workflow 真相源；Redis 故障不应造成工作流状态丢失。

### 3.5 Sandbox 决策

K8s-v1 保留 Vercel Sandbox，原因不是它不能替换，而是当前产品能力依赖以下完整语义：

- 可恢复的 sandbox ID/state；
- 文件系统持久性与 snapshot；
- shell、文件读写、Git、端口公开预览；
- 超时、休眠、恢复和网络凭据代理。

一次性用 Kubernetes Job 替换只解决了“执行一条命令”，会破坏会话工作区和恢复语义。v1 通过显式 Access Token 从 K8s 调用 Vercel Sandbox，先保持功能等价。

K8s-v2 再增加 `{ type: "kubernetes" }` Provider，建议形态为独立 Sandbox Controller，而不是让 Web Pod 直接拥有宽泛 Kubernetes RBAC：

```text
Agent workflow -> Sandbox Controller API -> isolated Pod + PVC
                                      \-> snapshot/object storage
                                      \-> preview routing
```

## 4. 代码与部署改造清单

### 4.1 应用代码

1. 给 `apps/web` 增加并锁定 `@workflow/world-postgres@5.0.0-beta.5`。
2. 将 `db:migrate:apply` 从 `build` 脚本移除；保留为显式发布命令。
3. `next.config.ts` 开启 standalone 输出，用多阶段 Node 24 镜像运行。
4. 增加：
   - `/api/health/live`：只证明 Node 事件循环和路由存活；
   - `/api/health/ready`：检查业务 PostgreSQL、Workflow PostgreSQL 和必要配置；Redis 是否纳入 readiness 由降级策略决定，v1 生产按必需处理。
5. 将站点公网地址统一为 `APP_URL`/`NEXT_PUBLIC_APP_URL`，移除对 `VERCEL_URL` 推导的硬依赖。
6. Better Auth 保留 GitHub OAuth；Vercel OAuth 变为可选 Provider。回调域名使用显式 `BETTER_AUTH_URL` 和可信 Host 配置。
7. AI Gateway 使用显式 `AI_GATEWAY_BASE_URL`、`AI_GATEWAY_API_KEY`；启动时校验，而不是依赖平台 OIDC。
8. 增加结构化日志字段：`requestId`、`userId`、`sessionId`、`chatId`、`workflowRunId`、`stepId`、`sandboxId`。

### 4.2 镜像

新增根目录多阶段 `Dockerfile`：

- build：Node 24 + Corepack + 锁定 pnpm，安装 monorepo 依赖并构建 Next standalone；
- runtime：非 root 用户、只复制 standalone/static/public 和必需产物；
- 镜像内不包含 `.env`、Git 凭据或生产密钥；
- 构建阶段不访问任何生产基础设施，也不执行数据库迁移。

### 4.3 Helm Chart

新增 `deploy/helm/open-agents`，至少包含：

- Deployment、Service、Ingress；
- ConfigMap 与 Secret 引用（支持 External Secrets，不在 values 中放明文）；
- migration/bootstrap Job；
- HPA、PDB、ServiceAccount、NetworkPolicy；
- topology spread/anti-affinity；
- liveness/readiness/startup probes；
- `preStop` 与足够的 `terminationGracePeriodSeconds`；
- Ingress SSE 配置：关闭响应缓冲，延长 read/send timeout，禁止中间层压缩破坏流刷新。

默认生产值：至少 3 个 Web Pod，PDB `minAvailable: 2`，滚动发布 `maxUnavailable: 0`。HPA 第一版以 CPU/内存为基础，获得 Workflow queue lag 指标后再接 KEDA 或自定义指标。

### 4.4 迁移与启动顺序

Helm upgrade 顺序：

1. 运行 Open Agents Drizzle migration Job；失败则阻止发布。
2. 运行 Workflow Postgres bootstrap Job；要求幂等并串行。
3. 滚动发布 Web Deployment。
4. readiness 通过后接流量。

不允许每个 Pod 启动时自动迁移，避免副本并发 DDL 和旧/新版本同时运行时的竞态。数据库变更以后遵循 expand -> deploy -> contract，而不是一次发布做破坏性 schema 修改。

## 5. 多实例正确性约束

K8s 改造完成不以“页面能打开”为验收，而以下不变量必须成立：

1. 同一 chat 同时提交两次，数据库 CAS 只允许一个活跃 run；另一个请求得到明确冲突/续接结果。
2. 请求落到 Pod A、流重连落到 Pod B，B 能从 Workflow PostgreSQL 按 index 继续输出。
3. Pod 在 Agent step 中被删除，未完成工作仍留在持久队列中，并由其他 Pod 重试/恢复。
4. 已完成 step 重放时不重复产生不可逆副作用。现有 Agent 工具先盘点副作用；未来交易下单必须使用 `tenant/user + workflowRunId + toolCallId` 作为幂等键。
5. 滚动升级期间旧 run 使用的 Workflow/step bundle 仍可执行；如果 SDK 不能保证跨版本路由，发布前必须 drain 或引入版本化 worker，不能直接覆盖。
6. 任意 Web Pod 不保存唯一会话真相；删除 Pod 不丢用户、聊天、工作流和流数据。

## 6. 测试与验收

### 6.1 CI

- 构建生产镜像并扫描依赖/镜像漏洞；
- 用 kind 或 k3d 部署 3 Pod；
- 执行数据库和 Workflow bootstrap；
- 运行 API、Workflow、SSE 重连 smoke test；
- `helm lint`、模板校验和策略检查。

### 6.2 必做故障测试

1. 聊天运行时删除接收请求的 Pod，工作流最终完成。
2. SSE 连接断开并经另一个 Pod 重连，无缺块、无重复块。
3. 同一 chat 并发 20 个提交，只产生一个有效 active run。
4. HPA 扩容/缩容过程中持续发起会话，运行不丢失。
5. 滚动升级时已有会话可完成或按声明策略安全 drain。
6. Redis 短暂故障时返回受控 503，不退化为每 Pod 独立限流。
7. PostgreSQL 主从切换后，连接可恢复且已确认的 Workflow 事件不丢失。
8. Sandbox 创建在一个 Pod、后续工具请求落到另一个 Pod，仍能连接同一 Sandbox。

### 6.3 v1 验收标准

- 3 个 Web Pod 随机负载均衡，无 sticky session 依赖；
- 上述故障测试全部通过；
- 发布、回滚和 migration runbook 可重复执行；
- 关键链路具备日志、指标和告警；
- 仓库当前核心功能在 K8s 环境无行为回退。

## 7. 可观测性与容量

首版采集：

- HTTP 延迟/错误率、SSE 活跃数与断线重连率；
- Workflow queued/running/retry/failed、queue lag、step duration；
- 每 Pod worker concurrency、事件循环延迟、内存；
- PostgreSQL 活跃连接、锁等待、慢查询、Graphile Worker backlog；
- Redis 延迟和限流失败；
- Sandbox 创建/恢复耗时、失败率和存活数量；
- 模型首 token 延迟、总耗时、token 和费用。

容量模型不能按“注册用户 100 万”直接换算 Pod 数，必须用至少四个业务量：峰值在线用户、每秒新消息、同时运行 Agent 数、平均每 run 的 step 数/时长。HPA 的核心指标最终应是 queue lag 和活跃流数，而不是只看 CPU。

## 8. 安全边界

- Web Pod 使用非 root、只读根文件系统并移除 Linux capabilities。
- 密钥通过 Secret/External Secrets 注入，不进入镜像和 Helm values。
- Web ServiceAccount 在 v1 不需要 Kubernetes 资源创建权限。
- NetworkPolicy 只允许访问 PostgreSQL、Redis、模型 Gateway、GitHub 和 Sandbox API。
- v2 Sandbox Controller 使用独立 ServiceAccount 和受限 namespace；用户执行 Pod 禁止访问控制面、业务数据库和云实例元数据。
- Sandbox egress、资源额度、超时、镜像白名单和审计日志属于 v2 上线硬门槛。

## 9. 风险与非目标

### 9.1 已知风险

- 当前 Workflow 是 `5.0.0-beta.5`；API 和存储格式存在升级风险，必须精确锁版本。
- `@workflow/world-postgres` 官方定位是多主机自托管的参考实现，并明确提示成熟生产环境可能需要独立 worker/更健壮队列。它适合验证 K8s 多副本正确性，但不能未经压测就宣称支撑百万并发。
- 嵌入式 worker 与 Web 同步扩缩，可能导致 HTTP 容量与 Workflow 容量互相牵制。
- K8s-v1 仍依赖 Vercel Sandbox，不是完全离线自托管。
- 长连接经过不同 Ingress/云 LB 时行为不同，必须在目标集群实际验证。

### 9.2 本阶段不做

- 不把 Open Agents 改造成 AI Trading 产品；
- 不重写 Agent Loop；
- 不替换 Workflow SDK 为 Temporal/Restate；
- 不实现 Kubernetes Sandbox；
- 不新增组织/租户/计费系统；
- 不承诺百万并发，只建立可测量、可扩展和可故障恢复的基础。

## 10. 大规模上线门槛

在面向大规模用户前，必须基于压测结果做一次架构决策：

- 若 Postgres World 的吞吐、版本路由和嵌入式 worker 满足目标，继续横向扩展并做数据库分区/连接治理。
- 若它成为瓶颈，保持 Agent、工具和业务模型不变，将 durable execution 后端替换为独立的 Restate/Temporal 或成熟的 Workflow Service。此时迁移的是编排层，不是推倒产品代码。
- 若 Sandbox 成为主要成本或容量瓶颈，推进 K8s-v2 Controller + 隔离执行池，并让回测/用户代码走独立队列和资源配额。

进入该决策前需要压测输出 P50/P95/P99、最大稳定 active runs、queue lag、每 run 数据增长、数据库 IOPS/连接数以及单 run 成本。

## 11. 预计实施顺序

用户批准本方案后，按以下小步提交：

1. **容器化基线**：standalone 构建、Dockerfile、健康检查、显式环境配置。
2. **持久 Workflow**：接入匹配版本的 Postgres World，补 bootstrap 和本地多进程验证。
3. **发布安全**：迁移从 build 移出，增加 migration/bootstrap Job。
4. **Helm/K8s**：Deployment、Service、Ingress、HPA、PDB、NetworkPolicy、Secrets。
5. **多副本测试**：kind/k3d 三副本、跨 Pod 流重连、抢占和 Pod kill 测试。
6. **可观测性与 runbook**：指标、结构化日志、发布/回滚/故障处理文档。

每一步独立提交并保持可回滚；K8s-v2 Sandbox 在 v1 验收之后另立方案。
