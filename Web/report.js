// 页面报错转发给 Swift 写日志。单独成文件：页面的 CSP 不许内联脚本（BookSchemeHandler.swift）
const report = m => window.webkit?.messageHandlers?.leaf?.postMessage({ type: "error", message: m })
addEventListener("error", e => report(`${e.message} @${e.filename}:${e.lineno}`))
for (const level of ["error", "warn"]) {
  const orig = console[level]
  console[level] = (...a) => { orig(...a); report(`console.${level}: ${a.map(String).join(" ")}`) }
}
addEventListener("unhandledrejection", e => report(`unhandled: ${e.reason?.message ?? e.reason}\n${e.reason?.stack ?? ""}`))
