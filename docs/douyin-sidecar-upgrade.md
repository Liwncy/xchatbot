# 抖音边车引用回复升级

xchatbot 现在会把抖音入站载荷中的 `referenceInfo` 转成通用引用消息。回复仍在当前会话时，抖音适配器会把原引用的 `referencedMessageId` 和 `hint` 透传给 sidecar `/send`。

## 配置检查

- `DOUYIN_API_BASE_URL` 指向 sidecar 的反向代理根
- `DOUYIN_TOKEN` 与 sidecar 使用同一串值
- sidecar 设置 `WORKER_WEBHOOK_URL` 指向当前 Worker 的 `/webhook/douyin`
- sidecar 设置 `MEDIA_BASE_URL` 后，引用图片和视频才会使用签名缓存地址

## 发布顺序

1. 先升级 sidecar 镜像并确认 `/health` 返回 `ready: true`
2. 再发布 xchatbot Worker
3. 发一条带图片的抖音引用消息，确认回复仍然带引用
4. 重启 sidecar，再打开同一条引用媒体，确认缓存文件可以恢复

## 回归命令

```sh
npm run typecheck
npm run check:douyin-reference
```

`check:douyin-reference` 会启动本地 sidecar 协议模拟服务，校验签名请求、引用消息 id、原始 hint 和媒体地址。
