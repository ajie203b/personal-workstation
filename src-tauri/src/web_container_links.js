(() => {
  if (window !== window.top || !/^https?:$/.test(location.protocol)) return
  function useCurrentView(element, attribute) {
    const raw = element.getAttribute(attribute) ?? document.querySelector('base[target]')?.target
    const target = raw?.trim().toLowerCase()
    if (!target || target === '_self' || target === '_parent' || target === '_top') return
    const isFrame = target !== '_blank' && target !== '_new'
      && Array.from(document.querySelectorAll('iframe[name], frame[name]'))
        .some(frame => frame.getAttribute('name')?.trim().toLowerCase() === target)
    if (!isFrame) element.setAttribute(attribute, '_self')
  }
  document.addEventListener('click', event => {
    const link = event.target instanceof Element && event.target.closest('a[href], area[href]')
    if (link) useCurrentView(link, 'target')
  }, true)
  document.addEventListener('submit', event => {
    if (event.submitter?.hasAttribute('formtarget')) useCurrentView(event.submitter, 'formtarget')
    else if (event.target instanceof HTMLFormElement) useCurrentView(event.target, 'target')
  }, true)
})()
