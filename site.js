// Shared by the public pages: a menu button for phones and tablets, and a call bar on phones.
(function () {
  var css = document.createElement('style')
  css.textContent =
    '.menu-btn,.call-bar{display:none}' +
    '@media (max-width:1024px){' +
    'nav .menu-btn{display:block;margin-left:auto;background:none;border:1px solid rgba(255,255,255,.3);border-radius:8px;color:#fff;font-size:22px;line-height:1;padding:8px 12px;cursor:pointer}' +
    'nav .nav-links{display:none}' +
    'nav .nav-links.open{display:flex;flex-direction:column;align-items:stretch;position:absolute;top:100%;left:0;right:0;background:#0d1b2a;padding:12px 20px 20px;max-height:80vh;overflow-y:auto}' +
    'nav .nav-links.open a{padding:13px 14px}' +
    '}' +
    '@media (max-width:768px){' +
    '.call-bar{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:999;justify-content:center;background:#b91c1c;color:#fff;font-weight:700;font-size:16px;padding:16px;text-decoration:none}' +
    'body{padding-bottom:56px}' +
    '}'
  document.head.appendChild(css)

  var nav = document.querySelector('nav')
  var links = nav && nav.querySelector('.nav-links')
  if (links) {
    var btn = document.createElement('button')
    btn.type = 'button'
    btn.className = 'menu-btn'
    btn.textContent = '☰'
    btn.setAttribute('aria-label', 'Menu')
    btn.setAttribute('aria-expanded', 'false')
    btn.addEventListener('click', function () {
      btn.setAttribute('aria-expanded', String(links.classList.toggle('open')))
    })
    nav.insertBefore(btn, links)
  }

  var bar = document.createElement('a')
  bar.className = 'call-bar'
  bar.href = 'tel:6362524203'
  bar.textContent = '📞 Emergency? Call (636) 252-4203'
  document.body.appendChild(bar)
})()
