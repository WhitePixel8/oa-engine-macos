from pathlib import Path
import webview
p=Path(webview.__file__).parent/'platforms/cocoa.py'
s=p.read_text()
a='        config = WebKit.WKWebViewConfiguration.alloc().init()'
if 'OA_MAC_HOME' not in s:
    assert a in s
    s=s.replace(a,a+'''
        if os.environ.get("OA_MAC_HOME"):
            config.setWebsiteDataStore_(WebKit.WKWebsiteDataStore.nonPersistentDataStore())''')
    s=s.replace("self.datastore = WebKit.WKWebsiteDataStore.defaultDataStore()", "self.datastore = config.websiteDataStore()")
    p.write_text(s)
js=p.parent.parent/'js/api.js'
s=js.read_text()
if 'new Function(' in s:
    a=s.index('      // Define the function body')
    b=s.index('      window.pywebview._returnValuesCallbacks',a)
    js.write_text(s[:a]+'''      nestedObject[functionName] = (name => (...args) => {
        const id = String(Math.random()).slice(2);
        return new Promise((resolve, reject) => {
          window.pywebview._checkValue(name, resolve, reject, id);
          window.pywebview._jsApiCallback(name, args, id);
        });
      })(funcName);
'''+s[b:])
u=p.parent.parent/'util.py'
u.write_text(u.read_text().replace("window.evaluate_js(", "window.run_js("))
