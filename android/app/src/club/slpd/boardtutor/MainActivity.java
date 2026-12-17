package club.slpd.boardtutor;
import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.*;
import android.Manifest;
import android.content.pm.PackageManager;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/**
 * WebView shell for the static boardtutor build.
 *
 * The page is NOT loaded from file:///android_asset/: ES module scripts
 * (type="module") and crossorigin stylesheets are blocked by CORS under a
 * file:// "null" origin, which left the app on a black screen. Instead the
 * assets are served through shouldInterceptRequest under the virtual
 * https://appassets.androidplatform.net/ origin (the same approach as
 * AndroidX WebViewAssetLoader, implemented manually because this shell is
 * built with aapt2/javac/d8 and has no Gradle/AndroidX dependency).
 * Under that https origin module scripts, CSS and localStorage all behave
 * like on the web version. Custom-API fetch is still subject to the API
 * provider's CORS policy, exactly like board.slpd.club.
 */
public class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private WebView web;
    private ValueCallback<Uri[]> fileCallback;

    @Override protected void onCreate(Bundle b){
        super.onCreate(b);
        if(checkSelfPermission(Manifest.permission.RECORD_AUDIO)!=PackageManager.PERMISSION_GRANTED)
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO},1);
        web=new WebView(this);
        WebSettings s=web.getSettings();
        s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false); s.setAllowContentAccess(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setLoadWithOverviewMode(true); s.setUseWideViewPort(true);
        web.setWebViewClient(new WebViewClient(){
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request){
                Uri url = request.getUrl();
                if(url==null || !ASSET_HOST.equals(url.getHost())) return null;
                return serveAsset(url.getPath());
            }
        });
        web.setWebChromeClient(new WebChromeClient(){
            @Override public void onPermissionRequest(PermissionRequest r){ r.grant(r.getResources()); }
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p){
                if(fileCallback!=null) fileCallback.onReceiveValue(null);
                fileCallback=cb;
                Intent i=p.createIntent(); i.addCategory(Intent.CATEGORY_OPENABLE);
                try{ startActivityForResult(i,2); }catch(Exception e){ fileCallback=null; return false; }
                return true;
            }
        });
        setContentView(web);
        web.loadUrl("https://" + ASSET_HOST + "/index.html");
    }

    private WebResourceResponse serveAsset(String path){
        if(path==null || path.equals("/") || path.isEmpty()) path="/index.html";
        String name = path.startsWith("/") ? path.substring(1) : path;
        // The service worker is pointless inside the APK (assets are already
        // local) and its cache could pin stale files across APK updates.
        // Answer 404 so registration fails quietly (the page catches it).
        if(name.equals("sw.js")) return notFound();
        if(name.contains("..")) return notFound();
        try{
            InputStream in = getAssets().open(name);
            String mime = mimeType(name);
            String encoding = mime.startsWith("text/") || mime.contains("json") || mime.contains("javascript")
                ? "utf-8" : null;
            Map<String,String> headers = new HashMap<>();
            headers.put("Cache-Control","no-store");
            return new WebResourceResponse(mime, encoding, 200, "OK", headers, in);
        }catch(Exception e){
            return notFound();
        }
    }

    private WebResourceResponse notFound(){
        return new WebResourceResponse("text/plain","utf-8",404,"Not Found",
            new HashMap<String,String>(),
            new ByteArrayInputStream("not found".getBytes(StandardCharsets.UTF_8)));
    }

    private String mimeType(String name){
        String n = name.toLowerCase();
        if(n.endsWith(".html")) return "text/html";
        if(n.endsWith(".js") || n.endsWith(".mjs")) return "text/javascript";
        if(n.endsWith(".css")) return "text/css";
        if(n.endsWith(".webmanifest")) return "application/manifest+json";
        if(n.endsWith(".json")) return "application/json";
        if(n.endsWith(".png")) return "image/png";
        if(n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if(n.endsWith(".gif")) return "image/gif";
        if(n.endsWith(".svg")) return "image/svg+xml";
        if(n.endsWith(".ico")) return "image/x-icon";
        if(n.endsWith(".woff2")) return "font/woff2";
        if(n.endsWith(".woff")) return "font/woff";
        if(n.endsWith(".ttf")) return "font/ttf";
        if(n.endsWith(".wasm")) return "application/wasm";
        if(n.endsWith(".mp3")) return "audio/mpeg";
        if(n.endsWith(".txt")) return "text/plain";
        return "application/octet-stream";
    }

    @Override protected void onActivityResult(int req,int res,Intent data){
        if(req==2 && fileCallback!=null){
            Uri[] uris=null;
            if(res==RESULT_OK && data!=null){
                if(data.getClipData()!=null){ int n=data.getClipData().getItemCount(); uris=new Uri[n];
                    for(int i=0;i<n;i++) uris[i]=data.getClipData().getItemAt(i).getUri(); }
                else if(data.getData()!=null) uris=new Uri[]{data.getData()};
            }
            fileCallback.onReceiveValue(uris); fileCallback=null;
        }
    }
    @Override public void onBackPressed(){ if(web!=null && web.canGoBack()) web.goBack(); else super.onBackPressed(); }
}
