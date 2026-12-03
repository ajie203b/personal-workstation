// 主题预置：React 挂载前同步解析 light / dark / system，避免首帧闪烁并同步 theme-color
(function () {
  try {
    var saved = JSON.parse(localStorage.getItem('ws-ui') || '{}')
    var st = saved && saved.state ? saved.state : {}
    var mode = st.themeMode || st.theme || 'system'
    var dark = mode === 'dark' || (mode === 'system' && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches)
    if (dark) {
      document.documentElement.classList.add('dark')
      var meta = document.querySelector('meta[name="theme-color"]')
      if (meta) meta.setAttribute('content', '#12151C')
    }
    if (st.accent && st.accent !== 'blue') {
      document.documentElement.dataset.accent = st.accent
    }
    if (st.motionEnabled === false) {
      document.documentElement.classList.add('no-motion')
    }
  } catch (e) { /* 忽略 */ }
})()
