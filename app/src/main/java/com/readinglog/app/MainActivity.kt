package com.readinglog.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.print.PrintAttributes
import android.print.PrintManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.os.Looper
import android.os.Message
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.FileProvider
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

/**
 * 독서 기록장 - 안드로이드 네이티브 래퍼.
 *
 * 앱 자산(app/src/main/assets)을 WebViewAssetLoader로
 * https://appassets.androidplatform.net/assets/ 에서 제공하므로
 * localStorage·IndexedDB, getUserMedia(후면 카메라), navigator.vibrate,
 * fetch(도서 검색 API)가 일반 HTTPS 웹페이지처럼 동작합니다.
 *
 * 이 파일에서 처리하는 웹뷰 ↔ 안드로이드 연결:
 *  1) 카메라 런타임 권한 (onPermissionRequest → RequestMultiplePermissions → grant)
 *  2) 파일 선택 (.json·.xlsx·.csv 백업 가져오기 / 사진)
 *  3) 자바스크립트 alert·confirm·prompt (앱이 확인창을 자주 씀)
 *  4) 백업·엑셀 파일 저장(다운로드/ReadingLog) 과 외부 링크 열기
 *  5) 내 파일에서 공유/열기로 들어온 백업(.json) 읽기 (ACTION_SEND / ACTION_VIEW)
 *  6) localStorage 할당량(5~10MB)을 넘는 기록을 담는 앱 내부 파일 저장소
 *     (AndroidBridge.readStore / writeStore / removeStore)
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var rootLayout: FrameLayout
    private lateinit var assetLoader: WebViewAssetLoader
    private val httpExecutor = Executors.newFixedThreadPool(2)

    /**
     * v1.0.2: 학교 PDF 분석용 PDF.js 본체(앱 내장 pdf.min.js + workerSrc 고정 꼬리 코드)를
     * 한 번만 읽어 캐시해 둡니다. shouldInterceptRequest 가 백그라운드 스레드에서 불리므로 volatile.
     */
    @Volatile
    private var pdfJsPatchedBytes: ByteArray? = null

    /**
     * window.open('', '_blank') 처럼 빈 새 창을 요청할 때 띄우는 팝업 웹뷰.
     * (예: 교과학습 문제지 '새 창에서 열기' 인쇄용 문서)
     */
    private var popupWebView: WebView? = null

    /** 공유/열기로 받은 백업 파일을 읽는 전용 스레드 (10MB 파일도 UI 를 막지 않게) */
    private val importExecutor = Executors.newSingleThreadExecutor()

    /**
     * 공유(ACTION_SEND)·열기(ACTION_VIEW)로 들어온 백업 파일의 본문.
     * 읽기가 끝나면 자바스크립트가 consumePendingImportJson() 으로 한 번만 가져갑니다.
     */
    @Volatile
    private var pendingImportJson: String? = null

    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var cameraImageUri: Uri? = null
    private var pendingPermissionRequest: PermissionRequest? = null

    // 갤러리 선택 + 카메라 촬영 결과
    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = filePathCallback
            filePathCallback = null
            if (callback == null) return@registerForActivityResult
            if (result.resultCode == RESULT_OK) {
                val data = result.data
                val uris = ArrayList<Uri>()
                val clip = data?.clipData
                if (clip != null) {
                    for (i in 0 until clip.itemCount) {
                        clip.getItemAt(i)?.uri?.let { uris.add(it) }
                    }
                }
                data?.data?.let { uris.add(it) }
                if (uris.isEmpty()) {
                    cameraImageUri?.let { uris.add(it) }
                }
                callback.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
            } else {
                callback.onReceiveValue(null)
            }
            cameraImageUri = null
        }

    // 카메라/마이크 런타임 권한 요청 결과
    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grants ->
            val request = pendingPermissionRequest
            pendingPermissionRequest = null
            if (request == null) return@registerForActivityResult
            val granted = request.resources.filter { resource ->
                when (resource) {
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                        grants[Manifest.permission.CAMERA] == true
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                        grants[Manifest.permission.RECORD_AUDIO] == true
                    else -> false
                }
            }
            try {
                if (granted.isNotEmpty()) {
                    request.grant(granted.toTypedArray())
                } else {
                    request.deny()
                }
            } catch (e: Exception) {
                Log.w(TAG, "permission grant failed", e)
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        assetLoader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", wasmAwareAssetHandler())
            .build()

        webView = WebView(this)
        webView.setBackgroundColor(CREAM_COLOR)
        // 새 창(팝업) 웹뷰를 본 화면 위에 겹쳐 띄울 수 있도록 루트 레이아웃에 담습니다.
        rootLayout = FrameLayout(this)
        rootLayout.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(rootLayout)

        val debugBuild = (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE) != 0
        if (debugBuild) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            useWideViewPort = true
            loadWithOverviewMode = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            setGeolocationEnabled(false)
            // target=_blank · window.open 새 창 요청을 WebChromeClient.onCreateWindow 로 받습니다.
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setSafeBrowsingEnabled(true)
            }
        }

        webView.addJavascriptInterface(AndroidBridge(), "AndroidBridge")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest
            ): WebResourceResponse? {
                // v1.0.2: 학교 PDF 업로드(pdfLib)가 외부 CDN 대신 앱에 내장한 PDF.js 를 쓰도록 가로챕니다.
                serveBundledPdfJs(request.url)?.let { return it }
                return assetLoader.shouldInterceptRequest(request.url)
            }

            /**
             * 본 화면의 모든 외부 링크 이동을 여기서 받아 기기의 브라우저·앱으로 넘깁니다.
             *  - intent://… (유튜브 앱 검색 등) → 해석해 실행, 실패 시 browser_fallback_url
             *  - http/https 외부 주소 → 기본 브라우저
             *  - tel: · mailto: · sms: · market:// 등 커스텀 스킴 → 해당 앱
             *  - blob:/data:/about:/javascript: → 웹뷰 안에서 처리하도록 그대로 둠
             */
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                if (url.host == ASSETS_HOST) return false
                if (!request.isForMainFrame) return false
                val scheme = url.scheme?.lowercase(Locale.US).orEmpty()
                // 사진(data:)·문서 미리보기(blob:)·스크립트·빈 문서는 외부 앱이 아니라 웹뷰 안에서 다룹니다.
                if (scheme == "about" || scheme == "javascript" || scheme == "data" || scheme == "blob") {
                    return false
                }
                val opened = openExternally(url.toString())
                // intent: 는 웹뷰가 직접 열 수 없으므로(ERR_UNKNOWN_URL_SCHEME) 성공 여부와 관계없이 처리됨으로 돌려줍니다.
                if (scheme == "intent") return true
                if (!opened) {
                    Toast.makeText(
                        this@MainActivity,
                        "이 링크를 열 수 있는 앱이 없습니다.",
                        Toast.LENGTH_SHORT
                    ).show()
                }
                return true
            }

            /**
             * 인쇄 브리지.
             *
             * 책장의 [인쇄]는 웹에서 window.print() 를 부릅니다. 안드로이드 웹뷰에는
             * 인쇄 기능이 없어 그대로 두면 아무 일도 일어나지 않으므로, 페이지가 다 뜨면
             * window.print 를 안드로이드 인쇄(PrintManager)로 바꿔 끼웁니다.
             * 인쇄물은 HTML 의 @media print + #printArea 규칙을 그대로 따라 인쇄/PDF 저장됩니다.
             */
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                view?.evaluateJavascript(PRINT_OVERRIDE_SCRIPT, null)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            /**
             * target=_blank 링크와 window.open 새 창 요청.
             * URL 을 여는 새 창은 팝업 웹뷰의 shouldOverrideUrlLoading 에서 기기의 브라우저·앱으로 넘기고,
             * 빈 새 창(window.open('', '_blank') — 인쇄용 문서 등)은 앱 안 팝업으로 띄워 보여 줍니다.
             */
            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?
            ): Boolean {
                if (resultMsg == null) return false
                val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
                val popup = try {
                    createPopupWebView()
                } catch (e: Exception) {
                    Log.w(TAG, "popup webview creation failed", e)
                    return false
                }
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread {
                    val missing = request.resources.filter { resource ->
                        when (resource) {
                            PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                                checkSelfPermission(Manifest.permission.CAMERA) !=
                                    PackageManager.PERMISSION_GRANTED
                            PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                                checkSelfPermission(Manifest.permission.RECORD_AUDIO) !=
                                    PackageManager.PERMISSION_GRANTED
                            else -> false
                        }
                    }
                    if (missing.isEmpty()) {
                        try {
                            request.grant(request.resources)
                        } catch (e: Exception) {
                            Log.w(TAG, "permission grant failed", e)
                        }
                    } else {
                        // 이전 요청이 응답 없이 남아 있으면 먼저 정리합니다.
                        try {
                            pendingPermissionRequest?.deny()
                        } catch (e: Exception) {
                            Log.w(TAG, "previous permission request cleanup failed", e)
                        }
                        pendingPermissionRequest = request
                        val androidPermissions = missing.map { resource ->
                            if (resource == PermissionRequest.RESOURCE_AUDIO_CAPTURE) {
                                Manifest.permission.RECORD_AUDIO
                            } else {
                                Manifest.permission.CAMERA
                            }
                        }.distinct().toTypedArray()
                        permissionLauncher.launch(androidPermissions)
                    }
                }
            }

            /**
             * <input type="file"> 처리.
             *
             * 사진 입력(accept="image/*")은 지금처럼 갤러리 + 카메라 촬영을 함께 보여 주고,
             * 백업 가져오기(accept=".json")나 엑셀·CSV(accept=".xlsx,.xls,.csv")는
             * type="*/*" 로 연다. application/json 으로 좁히면 안드로이드 문서 선택기가
             * .json 파일을 회색으로 막거나 목록에서 아예 감추는 경우가 흔하고,
             * .json 을 application/octet-stream / text/plain 으로 보는 기기도 있다.
             *
             * 문서 파일은 ACTION_GET_CONTENT + createChooser 대신 ACTION_OPEN_DOCUMENT 로
             * 바로 연다. 삼성 One UI(안드로이드 13~15)에서는 GET_CONTENT 를 선택창으로
             * 감싸면 사진/미디어 위주 선택기로 연결되거나 다운로드 폴더의 .json 이
             * 목록에서 빠지는 일이 있어, 문서 선택기(문서 앱)를 직접 띄운다.
             * 문서 앱이 없어 열지 못하면 예전 방식으로 한 번 더 시도한다.
             *
             * 두 번째 기회로 ACTION_GET_CONTENT(모든 파일)를 선택창의 첫 항목(EXTRA_INITIAL_INTENTS)
             * 으로 함께 넣는다. 삼성 One UI 에서는 문서 선택기(DocumentsUI)에 없는 파일을
             * 삼성 내 파일(My Files)의 GET_CONTENT 로는 고를 수 있어, 둘 다 보여 준다.
             */
            override fun onShowFileChooser(
                view: WebView?,
                callback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                if (callback == null) return false
                filePathCallback?.onReceiveValue(null)
                filePathCallback = callback
                cameraImageUri = null

                val acceptTypes = params?.acceptTypes
                    ?.map { it.trim().lowercase(Locale.US) }
                    ?.filter { it.isNotEmpty() }
                    .orEmpty()
                val imageOnly = acceptTypes.isEmpty() ||
                    acceptTypes.any { it == "image/*" || it.startsWith("image/") }
                val multiple = params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE

                val target: Intent = if (!imageOnly) {
                    // v1.0.2: 학교 PDF 업로드(#schoolFile, accept="application/pdf,.pdf")가
                    // 문서 선택기에서 고른 content:// URI 를 웹뷰가 읽을 수 있도록 읽기 권한 플래그를
                    // 선택 인텐트와 선택창 모두에 붙입니다. PDF 도 파일 형식 필터를 좁히지 않고
                    // "*/*" 로 열어 삼성 내 파일·DocumentsUI 어느 쪽에서도 바로 고를 수 있게 합니다.
                    val documentIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    Intent.createChooser(documentIntent, "파일 선택").apply {
                        putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(contentIntent))
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                } else {
                    val cameraIntent = buildCameraIntent()
                    if (cameraIntent != null && params?.isCaptureEnabled == true) {
                        // capture 속성이 있는 입력은 카메라를 바로 연다(실패하면 아래 선택창으로).
                        if (launchChooser(cameraIntent)) return true
                    }
                    val galleryIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "image/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    Intent.createChooser(galleryIntent, "사진 선택").apply {
                        if (cameraIntent != null) {
                            putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                        }
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                }
                if (launchChooser(target)) return true
                if (!imageOnly) {
                    // 문서 선택기(ACTION_OPEN_DOCUMENT)를 열 앱이 없을 때만 예전 방식으로.
                    val legacyIntent = Intent.createChooser(Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }, "파일 선택").apply {
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    if (launchChooser(legacyIntent)) return true
                }
                // 아무 앱도 열 수 없으면 웹뷰가 기다리지 않도록 취소를 돌려준다.
                filePathCallback = null
                cameraImageUri = null
                return false
            }

            /* 앱이 confirm/prompt 로 확인을 받는 곳이 많아 웹뷰 기본 동작에 맡기지 않습니다. */
            override fun onJsAlert(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsConfirm(
                view: WebView?,
                url: String?,
                message: String?,
                result: JsResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm() }
                    .setNegativeButton("취소") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onJsPrompt(
                view: WebView?,
                url: String?,
                message: String?,
                defaultValue: String?,
                result: JsPromptResult?
            ): Boolean {
                if (result == null) return false
                if (isFinishing || isDestroyed) {
                    result.cancel()
                    return true
                }
                val input = EditText(this@MainActivity).apply {
                    setText(defaultValue ?: "")
                    setSingleLine(false)
                    setSelection(text.length)
                }
                val container = FrameLayout(this@MainActivity).apply {
                    val pad = (16 * resources.displayMetrics.density).toInt()
                    setPadding(pad, pad / 2, pad, 0)
                    addView(
                        input,
                        FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT
                        )
                    )
                }
                AlertDialog.Builder(this@MainActivity)
                    .setMessage(message ?: "")
                    .setView(container)
                    .setCancelable(false)
                    .setPositiveButton("확인") { _, _ -> result.confirm(input.text.toString()) }
                    .setNegativeButton("취소") { _, _ -> result.cancel() }
                    .setOnCancelListener { result.cancel() }
                    .show()
                return true
            }

            override fun onConsoleMessage(message: ConsoleMessage): Boolean {
                Log.d(TAG, "[web] ${message.message()} (${message.sourceId()}:${message.lineNumber()})")
                return true
            }
        }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // 새 창 팝업이 떠 있으면 먼저 팝업을 닫습니다.
                val popup = popupWebView
                if (popup != null) {
                    if (popup.canGoBack()) popup.goBack() else closePopupNow()
                    return
                }
                webView.evaluateJavascript(BACK_SCRIPT) { value ->
                    val handled = value?.trim()?.trim('"') == "true"
                    if (!handled) {
                        moveTaskToBack(true)
                    }
                }
            }
        })

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(START_URL)
        }

        // 화면 회전 등으로 다시 만들어질 때는 이미 처리한 공유 파일을 또 가져오지 않습니다.
        if (savedInstanceState == null) {
            handleImportIntent(intent)
        }
    }

    /** 앱이 이미 떠 있는 상태에서 내 파일 → 공유/열기 로 다시 들어온 경우 */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleImportIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (::webView.isInitialized) {
            webView.saveState(outState)
        }
    }

    /** 화면을 벗어나기 직전에 대기 중인 자동 백업을 마저 씁니다(강제 종료 대비). */
    override fun onPause() {
        try {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(
                    "(function(){try{if(window.woodAutoBackupNow)window.woodAutoBackupNow();}catch(e){}})()",
                    null
                )
            }
        } catch (e: Exception) {
            Log.w(TAG, "onPause auto backup failed", e)
        }
        super.onPause()
    }

    override fun onDestroy() {
        httpExecutor.shutdownNow()
        importExecutor.shutdownNow()
        closePopupNow()
        if (::webView.isInitialized) {
            webView.destroy()
        }
        super.onDestroy()
    }

    // ------------------------------------------------------------------
    // 공유(ACTION_SEND) / 열기(ACTION_VIEW) 로 받은 백업 파일
    // ------------------------------------------------------------------

    /**
     * 내 파일(My Files)에서 .json 을 길게 눌러 공유하거나 "다른 앱으로 열기"로 이 앱을 고르면
     * 여기로 들어옵니다. 파일 읽기는 백그라운드에서 하고, 다 읽은 뒤 웹뷰 쪽에 알립니다.
     */
    private fun handleImportIntent(intent: Intent?) {
        val uri = importUriFrom(intent) ?: return
        // v3.4.0: 설치 파일(.apk)까지 백업 복원으로 가로채지 않습니다.
        if (isPackageFile(uri)) {
            runOnUiThread {
                Toast.makeText(
                    this,
                    "설치 파일(.apk)은 여기서 열지 않아요. 내 파일에서 눌러 설치해 주세요.",
                    Toast.LENGTH_LONG
                ).show()
            }
            return
        }
        importExecutor.execute {
            val text = try {
                readTextFromUri(uri)
            } catch (e: SecurityException) {
                Log.w(TAG, "import uri permission denied: $uri", e)
                null
            } catch (e: Exception) {
                Log.w(TAG, "import read failed: $uri", e)
                null
            }
            if (text == null) {
                runOnUiThread {
                    Toast.makeText(
                        this,
                        "공유한 파일을 읽지 못했습니다. 내 파일에서 다시 시도해 주세요.",
                        Toast.LENGTH_LONG
                    ).show()
                }
                return@execute
            }
            pendingImportJson = text
            runOnUiThread { notifyPendingImport() }
        }
    }

    /** .apk·.apks·.aab 처럼 앱을 설치하는 파일인지 확인합니다. */
    private fun isPackageFile(uri: Uri): Boolean {
        val type = try { contentResolver.getType(uri) } catch (e: Exception) { null }
        if (type == "application/vnd.android.package-archive") return true
        val name = try {
            contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) c.getString(0) else null
            }
        } catch (e: Exception) { null }
        val shown = name ?: uri.lastPathSegment ?: return false
        val lower = shown.lowercase()
        return lower.endsWith(".apk") || lower.endsWith(".apks") || lower.endsWith(".aab")
    }

    private fun importUriFrom(intent: Intent?): Uri? {
        if (intent == null) return null
        return when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND, Intent.ACTION_SEND_MULTIPLE -> {
                @Suppress("DEPRECATION")
                val stream = intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
                stream ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
            }
            else -> null
        }
    }

    /** 공유된 파일을 UTF-8 텍스트로 읽고, 맨 앞 BOM 은 지웁니다. */
    private fun readTextFromUri(uri: Uri): String? {
        val declaredSize = try {
            contentResolver.openAssetFileDescriptor(uri, "r")?.use { it.length } ?: -1L
        } catch (e: Exception) {
            -1L
        }
        if (declaredSize > MAX_IMPORT_BYTES) {
            throw IOException("백업 파일이 너무 큽니다(" + declaredSize / (1024 * 1024) + "MB)")
        }
        val text = contentResolver.openInputStream(uri)?.use { stream ->
            stream.bufferedReader(Charsets.UTF_8).readText()
        } ?: return null
        return text.removePrefix("\uFEFF")
    }

    /** app.js 가 준비되어 있으면 바로 확인하고, 아니면 부팅 때 app.js 가 직접 부릅니다. */
    private fun notifyPendingImport() {
        if (!::webView.isInitialized) return
        webView.evaluateJavascript(IMPORT_CHECK_SCRIPT, null)
    }

    private fun launchChooser(intent: Intent): Boolean {
        return try {
            fileChooserLauncher.launch(intent)
            true
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "file chooser unavailable", e)
            Toast.makeText(this, "이 기기에서 파일을 선택할 앱을 찾지 못했습니다.", Toast.LENGTH_SHORT).show()
            false
        } catch (e: Exception) {
            Log.w(TAG, "file chooser failed", e)
            false
        }
    }

    private fun buildCameraIntent(): Intent? {
        return try {
            val photoFile = createImageFile()
            val photoUri = FileProvider.getUriForFile(
                this@MainActivity,
                "$packageName.fileprovider",
                photoFile
            )
            cameraImageUri = photoUri
            Intent(MediaStore.ACTION_IMAGE_CAPTURE).apply {
                putExtra(MediaStore.EXTRA_OUTPUT, photoUri)
                addFlags(
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or
                        Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
        } catch (e: IOException) {
            Log.w(TAG, "camera intent unavailable", e)
            cameraImageUri = null
            null
        } catch (e: Exception) {
            Log.w(TAG, "camera app unavailable", e)
            cameraImageUri = null
            null
        }
    }

    private fun startPrint(target: WebView? = null) {
        if (isFinishing || isDestroyed) return
        val view: WebView = when {
            target != null -> target
            ::webView.isInitialized -> webView
            else -> return
        }
        try {
            val printManager = getSystemService(PRINT_SERVICE) as? PrintManager
            if (printManager == null) {
                Toast.makeText(this, "이 기기에서 인쇄를 열 수 없습니다.", Toast.LENGTH_SHORT).show()
                return
            }
            val attributes = PrintAttributes.Builder()
                .setMediaSize(PrintAttributes.MediaSize.ISO_A4)
                .build()
            @Suppress("DEPRECATION")
            val adapter = view.createPrintDocumentAdapter("북쑥 인쇄")
            printManager.print("북쑥", adapter, attributes)
        } catch (e: Exception) {
            Log.e(TAG, "print failed", e)
            Toast.makeText(this, "인쇄 화면을 열지 못했습니다.", Toast.LENGTH_SHORT).show()
        }
    }

    // ------------------------------------------------------------------
    // 외부 링크 · 커스텀 스킴 · intent:// · 새 창(팝업)
    // ------------------------------------------------------------------

    /** 결과를 UI 스레드에서 받아 돌려줍니다(JS 브리지는 백그라운드 스레드에서 불립니다). */
    private fun <T> runOnUiThreadWithResult(action: () -> T): T {
        if (Looper.myLooper() == Looper.getMainLooper()) return action()
        val task = FutureTask<T>(Callable { action() })
        runOnUiThread(task)
        return task.get(8, TimeUnit.SECONDS)
    }

    /**
     * 외부 URL·커스텀 스킴(tel:, mailto:, sms:, market:// 등)을 기기의 다른 앱(기본 브라우저·메일·전화 등)으로 엽니다.
     * 스킴이 없는 주소(예: naver.com)는 https:// 를 붙입니다.
     */
    private fun launchExternalUrl(rawUrl: String): Boolean {
        val target = rawUrl.trim()
        if (target.isEmpty()) return false
        val lower = target.lowercase(Locale.US)
        if (lower.startsWith("intent:")) return launchIntentUri(target)
        // 웹뷰 안에서만 의미가 있는 주소는 외부 앱으로 넘기지 않습니다.
        if (lower.startsWith("about:") || lower.startsWith("javascript:") ||
            lower.startsWith("data:") || lower.startsWith("blob:")
        ) return false
        val normalized = if (URL_SCHEME_REGEX.containsMatchIn(target)) target else "https://$target"
        val intent = try {
            Intent(Intent.ACTION_VIEW, Uri.parse(normalized))
        } catch (e: Exception) {
            Log.w(TAG, "external url parse failed: $target", e)
            return false
        }
        return startExternalIntent(intent)
    }

    /** 기기의 다른 앱을 시작합니다. 열 수 있는 앱이 없거나 막히면 false. */
    private fun startExternalIntent(intent: Intent): Boolean {
        return try {
            startActivity(intent)
            true
        } catch (e: ActivityNotFoundException) {
            Log.w(TAG, "no activity for ${intent.data}", e)
            false
        } catch (e: SecurityException) {
            Log.w(TAG, "external intent blocked: ${intent.data}", e)
            false
        } catch (e: Exception) {
            Log.w(TAG, "external intent failed: ${intent.data}", e)
            false
        }
    }

    /**
     * intent://… (예: 유튜브 앱에서 책 검색)을 해석해 실행합니다.
     * 1) 지정 앱(YouTube 등) 실행 → 2) 실패 시 browser_fallback_url(웹 검색) →
     * 3) 그래도 실패하면 package 가 있을 때 마켓으로 안내합니다.
     * 반환값: 실제로 무언가를 열었으면 true.
     */
    private fun launchIntentUri(rawUrl: String): Boolean {
        val intent = try {
            Intent.parseUri(rawUrl.trim(), Intent.URI_INTENT_SCHEME)
        } catch (e: Exception) {
            Log.w(TAG, "intent URI parse failed: $rawUrl", e)
            return false
        }
        // 웹 페이지에서 온 intent URI 는 외부 앱의 BROWSABLE 화면만 열 수 있게 제한합니다.
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        intent.component = null
        try {
            intent.selector = null
        } catch (e: Exception) {
            Log.w(TAG, "intent selector clear failed", e)
        }
        if (startExternalIntent(intent)) return true

        val fallback = intent.getStringExtra("browser_fallback_url")?.trim().orEmpty()
        if (fallback.startsWith("http://", ignoreCase = true) || fallback.startsWith("https://", ignoreCase = true)) {
            val fallbackIntent = Intent(Intent.ACTION_VIEW, Uri.parse(fallback))
            if (startExternalIntent(fallbackIntent)) return true
        }
        val pkg = intent.`package`
        if (!pkg.isNullOrBlank()) {
            val market = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$pkg"))
            if (startExternalIntent(market)) return true
        }
        return false
    }

    /**
     * 웹뷰의 링크 이동 결과로 돌려주는 함수.
     * intent:// 는 웹뷰가 직접 열면 ERR_UNKNOWN_URL_SCHEME 가 나므로 성공·실패와 관계없이 true(처리됨)를 돌려줍니다.
     */
    private fun openExternally(url: String): Boolean {
        val target = url.trim()
        if (target.isEmpty()) return false
        if (target.startsWith("intent:", ignoreCase = true)) {
            launchIntentUri(target)
            return true
        }
        return launchExternalUrl(target)
    }

    /** JS 브리지 openUrl 용: 실제 성공 여부를 알려 주어 실패 시 JS 가 웹 링크로 다시 시도하게 합니다. */
    private fun openUrlFromBridge(url: String): Boolean {
        val target = url.trim()
        if (target.isEmpty()) return false
        if (target.startsWith("intent:", ignoreCase = true)) return launchIntentUri(target)
        return launchExternalUrl(target)
    }

    /**
     * 새 창 요청(onCreateWindow)으로 만드는 팝업 웹뷰.
     * 처음에는 보이지 않다가 빈 새 창(about:blank)에 문서가 그려지면 화면에 보여 줍니다.
     * 외부 URL 로 이동하면 팝업을 닫고 기기의 브라우저·앱으로 엽니다.
     */
    @SuppressLint("SetJavaScriptEnabled")
    private fun createPopupWebView(): WebView {
        closePopupNow()
        val popup = WebView(this)
        popup.setBackgroundColor(CREAM_COLOR)
        popup.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            useWideViewPort = true
            loadWithOverviewMode = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            textZoom = 100
            cacheMode = WebSettings.LOAD_DEFAULT
            setGeolocationEnabled(false)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                setSafeBrowsingEnabled(true)
            }
        }
        popup.addJavascriptInterface(PopupBridge(popup), "AndroidBridge")
        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                if (popup !== popupWebView) return true
                return handlePopupNavigation(request.url)
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                if (popup !== popupWebView) return
                val uri = url?.trim()?.takeIf { it.isNotEmpty() }?.let { Uri.parse(it) } ?: return
                val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
                // 빈 새 창(about:blank)·스크립트·데이터·앱 자산은 팝업 안에서 그대로.
                if (scheme == "about" || scheme == "javascript" || scheme == "data" || uri.host == ASSETS_HOST) return
                // shouldOverrideUrlLoading 을 거치지 않고 바로 로드된 외부 주소도 놓치지 않고 기기의 앱으로 넘깁니다.
                handlePopupNavigation(uri)
            }

            override fun onPageCommitVisible(view: WebView?, url: String?) {
                super.onPageCommitVisible(view, url)
                if (popup === popupWebView) revealPopup()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (popup === popupWebView) {
                    revealPopup()
                    view?.evaluateJavascript(PRINT_OVERRIDE_SCRIPT, null)
                }
            }
        }
        popup.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                super.onProgressChanged(view, newProgress)
                if (newProgress >= 100 && popup === popupWebView) {
                    revealPopup()
                    view?.evaluateJavascript(PRINT_OVERRIDE_SCRIPT, null)
                }
            }
        }
        popup.visibility = View.INVISIBLE
        popupWebView = popup
        rootLayout.addView(
            popup,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
        )
        // 빈 새 창은 페이지가 불러오기 완료를 알려 주지 않을 때도 있어,
        // 잠시 뒤에도 팝업이 열려 있으면 화면에 보여 줍니다.(외부 URL 팝업은 그 전에 닫힙니다)
        popup.postDelayed({
            if (popup === popupWebView) {
                revealPopup()
                popup.evaluateJavascript(PRINT_OVERRIDE_SCRIPT, null)
            }
        }, 350)
        return popup
    }

    /** 새 창이 문서를 그리기 시작하면 화면에 보여 줍니다. */
    private fun revealPopup() {
        val popup = popupWebView ?: return
        if (popup.visibility != View.VISIBLE) popup.visibility = View.VISIBLE
    }

    /**
     * 팝업 웹뷰의 이동을 처리합니다.
     *  - about:/javascript:/data: → 팝업 안에서 그대로 표시 (인쇄용 새 문서 등)
     *  - blob: → 웹뷰 안의 파일을 읽어 기기의 뷰어 앱으로 엽니다 (학교 '원본 PDF 보기')
     *  - intent:/http(s):/기타 스킴 → 기기의 브라우저·앱으로 열고 팝업을 닫습니다
     */
    private fun handlePopupNavigation(uri: Uri): Boolean {
        val url = uri.toString().trim()
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        if (uri.host == ASSETS_HOST) return false
        if (scheme == "about" || scheme == "javascript" || scheme == "data") return false
        if (scheme == "blob") {
            openBlobInExternalViewer(url)
            closePopupSoon()
            return true
        }
        val opened = if (scheme == "intent") launchIntentUri(url) else launchExternalUrl(url)
        if (!opened) {
            Toast.makeText(this, "이 링크를 열 수 있는 앱이 없습니다.", Toast.LENGTH_SHORT).show()
        }
        closePopupSoon()
        return true
    }

    /** 팝업이 가리키는 blob: URL 을 본 화면 웹뷰에서 base64 로 읽어 기기의 뷰어 앱으로 엽니다. */
    private fun openBlobInExternalViewer(blobUrl: String) {
        if (!::webView.isInitialized) return
        val script = "(function(){try{" +
            "var x=new XMLHttpRequest();x.open('GET'," + JSONObject.quote(blobUrl) + ",true);" +
            "x.responseType='blob';" +
            "x.onload=function(){try{var r=new FileReader();r.onload=function(){try{" +
            "var s=String(r.result||'');var i=s.indexOf(',');" +
            "AndroidBridge.openBlobBase64(String(x.response&&x.response.type||'application/pdf'),i>=0?s.slice(i+1):'');" +
            "}catch(e){}};r.onerror=function(){try{AndroidBridge.toast('파일을 읽지 못했습니다.');}catch(e){}};" +
            "r.readAsDataURL(x.response);}catch(e){}};" +
            "x.onerror=function(){try{AndroidBridge.toast('파일을 읽지 못했습니다.');}catch(e){}};" +
            "x.send();" +
            "}catch(e){}})()"
        webView.evaluateJavascript(script, null)
    }

    /** 웹뷰 안(IndexedDB 등)의 blob 파일을 임시 파일로 만들어 기기의 PDF 뷰어 등으로 엽니다. */
    private fun openSharedBlob(rawMime: String, base64: String) {
        val mime = rawMime.trim().takeIf { it.contains('/') && it.length <= 100 } ?: "application/pdf"
        val bytes = try {
            if (base64.isBlank()) null else Base64.decode(base64, Base64.DEFAULT)
        } catch (e: Exception) {
            null
        }
        if (bytes == null || bytes.isEmpty()) {
            Toast.makeText(this, "파일을 읽지 못했습니다.", Toast.LENGTH_SHORT).show()
            return
        }
        val ext = when {
            mime.contains("pdf") -> "pdf"
            mime.startsWith("image/") -> mime.substringAfter('/').substringBefore('+').take(8).ifBlank { "img" }
            else -> "bin"
        }
        val dir = File(cacheDir, "shared").apply { mkdirs() }
        dir.listFiles()?.forEach { if (it.isFile) it.delete() }
        val file = File(dir, "shared_" + System.currentTimeMillis() + "." + ext)
        file.writeBytes(bytes)
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        val viewIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mime)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        val chooser = Intent.createChooser(viewIntent, "원본 파일 열기").apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        if (startExternalIntent(chooser)) return
        // 열 수 있는 뷰어 앱이 없으면 다운로드 폴더에 저장해 알려 줍니다.
        val name = "북쑥_원본_" + SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date()) + "." + ext
        val saved = saveBytes(name, mime, bytes)
        if (saved.startsWith("OK:")) {
            Toast.makeText(this, "파일 뷰어가 없어 저장했습니다 · " + saved.removePrefix("OK:"), Toast.LENGTH_LONG).show()
        } else {
            Toast.makeText(this, "파일을 열지 못했습니다.", Toast.LENGTH_SHORT).show()
        }
    }

    /** 팝업 웹뷰용 최소 브리지: 인쇄(window.print)와 알림만 지원합니다. */
    private inner class PopupBridge(private val popup: WebView) {
        @JavascriptInterface
        fun printPage() {
            runOnUiThread {
                if (popup === popupWebView) startPrint(popup)
            }
        }

        @JavascriptInterface
        fun toast(message: String) {
            runOnUiThread {
                Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show()
            }
        }
    }

    private fun closePopupNow() {
        val popup = popupWebView ?: return
        popupWebView = null
        try {
            popup.stopLoading()
            (popup.parent as? ViewGroup)?.removeView(popup)
            popup.removeJavascriptInterface("AndroidBridge")
            popup.destroy()
        } catch (e: Exception) {
            Log.w(TAG, "popup close failed", e)
        }
    }

    private fun closePopupSoon() {
        val popup = popupWebView ?: return
        popup.post {
            if (popupWebView === popup) closePopupNow()
        }
    }

    /**
     * assets 폴더를 그대로 제공하되,
     *  - .wasm 파일은 application/wasm 으로 응답해 WebAssembly.instantiateStreaming 이 동작하게 하고
     *  - .js 파일은 application/javascript 로 명시해 Web Worker(pdf.worker.min.js)가
     *    MIME 타입 오류로 거절되지 않게 합니다.
     */
    private fun wasmAwareAssetHandler(): WebViewAssetLoader.PathHandler {
        val assetsHandler = WebViewAssetLoader.AssetsPathHandler(this)
        return object : WebViewAssetLoader.PathHandler {
            override fun handle(path: String): WebResourceResponse? {
                val response = assetsHandler.handle(path) ?: return null
                if (path.endsWith(".wasm", ignoreCase = true)) {
                    return WebResourceResponse("application/wasm", "UTF-8", response.data)
                }
                if (path.endsWith(".js", ignoreCase = true) || path.endsWith(".mjs", ignoreCase = true)) {
                    return WebResourceResponse("application/javascript", "UTF-8", response.data)
                }
                return response
            }
        }
    }

    // ------------------------------------------------------------------
    // v1.0.2: 앱 내장 PDF.js (학교 PDF 업로드)
    // ------------------------------------------------------------------

    /**
     * HTML 의 pdfLib() 은 PDF.js 를 cdnjs.cloudflare.com 에서 불러오도록 되어 있습니다.
     * 앱 안에서는 그 요청을 가로채 assets/vendor 에 내장한 PDF.js 3.11.174 로 응답합니다.
     *  - .../pdf.js/3.11.174/pdf.min.js        → assets/vendor/pdf.min.js (+ workerSrc 고정 꼬리 코드)
     *  - .../pdf.js/3.11.174/pdf.worker.min.js → assets/vendor/pdf.worker.min.js
     * 네트워크가 없거나 느려도, 교차 출처 Worker 가 막혀도 학교 PDF 등록이 바로 동작합니다.
     */
    private fun serveBundledPdfJs(url: Uri): WebResourceResponse? {
        val scheme = url.scheme?.lowercase(Locale.US)
        if (scheme != "https" && scheme != "http") return null
        if (url.host?.lowercase(Locale.US) != PDFJS_CDN_HOST) return null
        val path = url.path.orEmpty()
        if (!path.contains("/pdf.js/")) return null
        return when (path.substringAfterLast('/').lowercase(Locale.US)) {
            "pdf.min.js", "pdf.js" -> servePdfJsMain()
            "pdf.worker.min.js", "pdf.worker.js" -> serveBundledScript(PDFJS_WORKER_ASSET)
            else -> null
        }
    }

    /** 내장 pdf.min.js 본문 끝에 workerSrc 를 같은 출처로 고정하는 꼬리 코드를 붙여 돌려줍니다. */
    private fun servePdfJsMain(): WebResourceResponse? {
        pdfJsPatchedBytes?.let { return scriptResponse(it) }
        return try {
            val original = assets.open(PDFJS_MAIN_ASSET).use { it.readBytes() }
            val patched = original + PDFJS_WORKER_PATCH.toByteArray(Charsets.UTF_8)
            pdfJsPatchedBytes = patched
            scriptResponse(patched)
        } catch (e: Exception) {
            Log.w(TAG, "bundled pdf.js missing: $PDFJS_MAIN_ASSET", e)
            null
        }
    }

    /** 내장 스크립트(assets/경로)를 application/javascript 로 응답합니다. */
    private fun serveBundledScript(assetPath: String): WebResourceResponse? {
        return try {
            val data = assets.open(assetPath)
            WebResourceResponse("application/javascript", "UTF-8", data).apply {
                responseHeaders = mapOf(
                    "Access-Control-Allow-Origin" to "*",
                    "Cache-Control" to "no-cache"
                )
            }
        } catch (e: Exception) {
            Log.w(TAG, "bundled asset missing: $assetPath", e)
            null
        }
    }

    private fun scriptResponse(bytes: ByteArray): WebResourceResponse {
        return WebResourceResponse(
            "application/javascript",
            "UTF-8",
            ByteArrayInputStream(bytes)
        ).apply {
            responseHeaders = mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "no-cache"
            )
        }
    }

    private fun createImageFile(): File {
        val timeStamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
        val dir = File(cacheDir, "images")
        if (!dir.exists() && !dir.mkdirs()) {
            Log.w(TAG, "cannot create cache image dir")
        }
        return File.createTempFile("camera_${timeStamp}_", ".jpg", dir)
    }

    // ------------------------------------------------------------------
    // 자바스크립트 브리지
    // ------------------------------------------------------------------
    inner class AndroidBridge {

        /** JSON/CSV 백업 파일을 다운로드 폴더에 저장합니다. */
        @JavascriptInterface
        fun saveFile(fileName: String, mimeType: String, content: String): String {
            return try {
                saveBytes(fileName, mimeType, content.toByteArray(Charsets.UTF_8))
            } catch (e: Exception) {
                Log.e(TAG, "saveFile failed", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        /** 엑셀(.xlsx) 처럼 바이너리 파일을 base64 로 받아 저장합니다. */
        @JavascriptInterface
        fun saveBase64File(fileName: String, mimeType: String, base64: String): String {
            return try {
                val bytes = Base64.decode(base64, Base64.DEFAULT)
                saveBytes(fileName, mimeType, bytes)
            } catch (e: Exception) {
                Log.e(TAG, "saveBase64File failed", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        /**
         * 화면 인쇄(안드로이드 인쇄 창 → 프린터 또는 PDF 저장).
         * app.js 의 인쇄·shelfPrint 가 window.print() 를 부르면 PRINT_OVERRIDE_SCRIPT 가
         * 이 함수로 넘겨 줍니다.
         */
        @JavascriptInterface
        fun printPage() {
            runOnUiThread { startPrint() }
        }

        /** 외부 링크(도서 검색 · 유튜브 앱 · 메일 등)를 엽니다. 실제로 열렸으면 true. */
        @JavascriptInterface
        fun openUrl(url: String): Boolean {
            return try {
                runOnUiThreadWithResult {
                    val ok = openUrlFromBridge(url)
                    if (!ok) {
                        Toast.makeText(
                            this@MainActivity,
                            "이 링크를 열 수 있는 앱이 없습니다.",
                            Toast.LENGTH_SHORT
                        ).show()
                    }
                    ok
                }
            } catch (e: Exception) {
                Log.w(TAG, "openUrl failed: $url", e)
                runOnUiThread {
                    Toast.makeText(this@MainActivity, "이 링크를 열 수 있는 앱이 없습니다.", Toast.LENGTH_SHORT).show()
                }
                false
            }
        }

        /** 웹뷰 안의 blob 파일(학교 원본 PDF 등)을 기기의 뷰어 앱으로 열게 합니다. */
        @JavascriptInterface
        fun openBlobBase64(mimeType: String, base64: String) {
            runOnUiThread {
                try {
                    openSharedBlob(mimeType, base64)
                } catch (e: Exception) {
                    Log.w(TAG, "openBlobBase64 failed", e)
                    Toast.makeText(this@MainActivity, "파일을 열지 못했습니다.", Toast.LENGTH_SHORT).show()
                }
            }
        }

        /** CORS 제한을 우회하기 위한 네이티브 HTTP GET. 결과는 window.__nativeHttpResult 로 전달됩니다. */
        @JavascriptInterface
        fun httpGet(id: String, url: String) {
            httpExecutor.execute {
                var connection: HttpURLConnection? = null
                var code = 0
                var body = ""
                try {
                    val opened = URL(url).openConnection() as HttpURLConnection
                    connection = opened
                    opened.requestMethod = "GET"
                    opened.connectTimeout = 10000
                    opened.readTimeout = 10000
                    opened.instanceFollowRedirects = true
                    opened.setRequestProperty(
                        "Accept",
                        "application/json, application/xml, text/xml, */*"
                    )
                    opened.setRequestProperty("User-Agent", "ReadingLogAndroid/1.0")
                    code = opened.responseCode
                    val stream = if (code in 200..299) opened.inputStream else opened.errorStream
                    body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                } catch (e: Exception) {
                    Log.w(TAG, "httpGet failed: $url", e)
                    code = 0
                    body = e.message ?: "network error"
                } finally {
                    connection?.disconnect()
                }
                deliverHttpResult(id, code, body)
            }
        }

        @JavascriptInterface
        fun toast(message: String) {
            runOnUiThread {
                Toast.makeText(this@MainActivity, message, Toast.LENGTH_SHORT).show()
            }
        }

        @JavascriptInterface
        fun platform(): String = "android"

        @JavascriptInterface
        fun appVersion(): String = VERSION_NAME

        // --------------------------------------------------------------
        // localStorage 대체 파일 저장소 (js/native-store.js 가 사용)
        // WebView 의 localStorage 는 한 사이트당 5~10MB 로 막혀 10MB 백업을
        // 합치면 QuotaExceededError 가 납니다. 큰 값은 앱 내부 파일로 보관합니다.
        // --------------------------------------------------------------

        /** 파일 저장소에서 값을 읽습니다. 파일이 없으면 null. */
        @JavascriptInterface
        fun readStore(key: String): String? {
            val file = storeFile(key) ?: return null
            return try {
                if (!file.exists()) null else file.readText(Charsets.UTF_8)
            } catch (e: Exception) {
                Log.e(TAG, "readStore failed: $key", e)
                null
            }
        }

        /** 값을 파일에 원자적으로 씁니다(임시 파일에 쓴 뒤 이름을 바꿈). "OK" 또는 "ERR:..." */
        @JavascriptInterface
        fun writeStore(key: String, value: String): String {
            val file = storeFile(key) ?: return "ERR:invalid-key"
            val bytes = value.toByteArray(Charsets.UTF_8)
            if (bytes.size > MAX_STORE_BYTES) return "ERR:too-large"
            return try {
                val temp = File(filesDir, file.name + ".tmp")
                FileOutputStream(temp).use { out ->
                    out.write(bytes)
                    out.flush()
                    out.fd.sync()
                }
                if (!temp.renameTo(file)) {
                    // 파일 시스템이 바꿔치기를 거부하면 직접 덮어씁니다(저장은 보장, 원자성만 약해짐).
                    FileOutputStream(file).use { out ->
                        out.write(bytes)
                        out.flush()
                        out.fd.sync()
                    }
                    temp.delete()
                }
                "OK"
            } catch (e: Exception) {
                Log.e(TAG, "writeStore failed: $key", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        @JavascriptInterface
        fun removeStore(key: String) {
            try {
                storeFile(key)?.delete()
            } catch (e: Exception) {
                Log.w(TAG, "removeStore failed: $key", e)
            }
        }

        /**
         * 데이터가 바뀔 때마다 다운로드/Bookssuk/bookssuk_autobackup.json 한 파일에
         * 조용히 덮어씁니다. 팝업·토스트 없이 같은 파일만 갱신하므로 파일이 쌓이지 않습니다.
         * 반환값: "OK:경로" 또는 "ERR:사유"
         */
        @JavascriptInterface
        fun writeAutoBackup(content: String): String {
            val bytes = content.toByteArray(Charsets.UTF_8)
            if (bytes.isEmpty()) return "ERR:empty"
            if (bytes.size > MAX_STORE_BYTES) return "ERR:too-large"
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    try {
                        writeAutoBackupToDownloads(bytes)
                    } catch (e: Exception) {
                        // 다운로드 폴더 쓰기가 막히면 앱 전용 폴더로 조용히 대체합니다.
                        Log.w(TAG, "downloads auto backup failed, fallback", e)
                        writeAutoBackupLegacy(bytes)
                    }
                } else {
                    writeAutoBackupLegacy(bytes)
                }
            } catch (e: Exception) {
                Log.e(TAG, "writeAutoBackup failed", e)
                "ERR:" + (e.message ?: "unknown")
            }
        }

        /** 공유/열기로 받은 백업 본문을 한 번만 돌려줍니다(가져가면 지웁니다). */
        @JavascriptInterface
        fun consumePendingImportJson(): String? {
            val value = pendingImportJson
            pendingImportJson = null
            return value
        }
    }

    /** 저장 키를 안전한 파일 이름으로 바꿉니다. 키가 길어도 서로 부딪치지 않게 해시를 붙입니다. */
    private fun storeFile(key: String): File? {
        if (key.isEmpty() || key.length > 256) return null
        val safeKey = key.replace(Regex("[^A-Za-z0-9_.-]"), "_").take(96)
        val tag = Integer.toHexString(key.hashCode())
        return File(filesDir, "store_${safeKey}_$tag.json")
    }

    private fun saveBytes(fileName: String, mimeType: String, bytes: ByteArray): String {
        val safeName = fileName
            .replace(Regex("[\\\\/:*?\"<>|]"), "_")
            .ifBlank { "reading-log-backup.json" }
        val type = mimeType.ifBlank { "application/json" }
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            saveToDownloads(safeName, type, bytes)
        } else {
            saveToAppDownloads(safeName, bytes)
        }
    }

    @RequiresApi(Build.VERSION_CODES.Q)
    private fun saveToDownloads(name: String, mimeType: String, bytes: ByteArray): String {
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mimeType)
            put(
                MediaStore.Downloads.RELATIVE_PATH,
                Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_FOLDER
            )
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val resolver = contentResolver
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: return "ERR:insert"
        val stream = resolver.openOutputStream(uri) ?: return "ERR:stream"
        stream.use { it.write(bytes) }
        val done = ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }
        resolver.update(uri, done, null, null)
        return "OK:" + Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_FOLDER + "/" + name
    }

    private fun saveToAppDownloads(name: String, bytes: ByteArray): String {
        val dir = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_FOLDER)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        val file = File(dir, name)
        file.writeBytes(bytes)
        return "OK:" + file.absolutePath
    }

    /**
     * 다운로드/Bookssuk/bookssuk_autobackup.json 을 덮어씁니다(Android 10+).
     * 같은 이름이 있으면 그 항목을 그대로 열어 내용만 바꿔 파일이 하나만 남습니다.
     */
    @RequiresApi(Build.VERSION_CODES.Q)
    private fun writeAutoBackupToDownloads(bytes: ByteArray): String {
        val relativePath = Environment.DIRECTORY_DOWNLOADS + "/" + AUTO_BACKUP_FOLDER
        val resolver = contentResolver
        val uri: Uri
        val existingId = try {
            resolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(MediaStore.Downloads._ID),
                MediaStore.Downloads.DISPLAY_NAME + "=? AND " + MediaStore.Downloads.RELATIVE_PATH + "=?",
                arrayOf(AUTO_BACKUP_NAME, relativePath + "/"),
                null
            )?.use { c -> if (c.moveToFirst()) c.getLong(0) else null }
        } catch (e: Exception) {
            Log.w(TAG, "auto backup query failed", e)
            null
        }
        if (existingId != null) {
            uri = ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, existingId)
        } else {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, AUTO_BACKUP_NAME)
                put(MediaStore.Downloads.MIME_TYPE, "application/json")
                put(MediaStore.Downloads.RELATIVE_PATH, relativePath)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: return "ERR:insert"
        }
        // "wt" = 기존 내용을 지우고 새로 씀 (같은 파일 하나만 유지)
        resolver.openOutputStream(uri, "wt")?.use { out ->
            out.write(bytes)
            out.flush()
        } ?: return "ERR:stream"
        resolver.update(
            uri,
            ContentValues().apply {
                put(MediaStore.Downloads.IS_PENDING, 0)
                put(MediaStore.Downloads.DATE_MODIFIED, System.currentTimeMillis() / 1000)
            },
            null,
            null
        )
        return "OK:" + relativePath + "/" + AUTO_BACKUP_NAME
    }

    /**
     * Android 9 이하: 공용 다운로드 폴더에 직접 씁니다.
     * 저장 권한이 없으면 앱 전용 다운로드 폴더로 조용히 대체합니다(자동 저장은 계속됨).
     */
    private fun writeAutoBackupLegacy(bytes: ByteArray): String {
        try {
            val dir = File(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                AUTO_BACKUP_FOLDER
            )
            if (!dir.exists()) dir.mkdirs()
            val file = File(dir, AUTO_BACKUP_NAME)
            val temp = File(dir, AUTO_BACKUP_NAME + ".tmp")
            FileOutputStream(temp).use { out ->
                out.write(bytes)
                out.flush()
                out.fd.sync()
            }
            if (!temp.renameTo(file)) {
                file.writeBytes(bytes)
                temp.delete()
            }
            return "OK:" + file.absolutePath
        } catch (e: Exception) {
            Log.w(TAG, "public auto backup failed, using app folder", e)
            val dir = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), AUTO_BACKUP_FOLDER)
            if (!dir.exists()) dir.mkdirs()
            val file = File(dir, AUTO_BACKUP_NAME)
            file.writeBytes(bytes)
            return "OK:" + file.absolutePath
        }
    }

    private fun deliverHttpResult(id: String, code: Int, body: String) {
        val script = "window.__nativeHttpResult(" +
            JSONObject.quote(id) + "," + code + "," + JSONObject.quote(body) + ");"
        runOnUiThread {
            if (::webView.isInitialized) {
                webView.evaluateJavascript(script, null)
            }
        }
    }

    companion object {
        private const val TAG = "ReadingLog"
        private const val ASSETS_HOST = "appassets.androidplatform.net"
        private const val START_URL = "https://appassets.androidplatform.net/assets/index.html"
        private const val DOWNLOAD_FOLDER = "ReadingLog"
        // v1.0.0 북쑥: 기존 '우드 라이브러리'·'BookTok' 앱과 같이 깔려 있어도 서로의 자동 백업 파일을
        // 덮어쓰지 않도록 폴더·파일 이름을 분리합니다(기존 앱 파일은 그대로 둡니다).
        private const val AUTO_BACKUP_FOLDER = "Bookssuk"
        private const val AUTO_BACKUP_NAME = "bookssuk_autobackup.json"
        private const val VERSION_NAME = "1.0.3"

        // v1.0.2: 학교 PDF 업로드용 PDF.js 내장 자산과 CDN 주소
        private const val PDFJS_CDN_HOST = "cdnjs.cloudflare.com"
        private const val PDFJS_MAIN_ASSET = "vendor/pdf.min.js"
        private const val PDFJS_WORKER_ASSET = "vendor/pdf.worker.min.js"

        /**
         * pdf.min.js 끝에 붙여 실행되는 코드.
         * HTML 은 스크립트가 로드되면(onload) window.pdfjsLib.GlobalWorkerOptions.workerSrc 를
         * 'https://cdnjs.cloudflare.com/.../pdf.worker.min.js' 로 대입합니다.
         * 그 값이 그대로 쓰이면 WebView 가 교차 출처 Worker 를 막으므로,
         * workerSrc 를 접근자 프로퍼티로 바꿔 pdf.worker*.js 주소가 들어오면
         * 앱 자산(같은 출처 https://appassets.androidplatform.net/assets/vendor/pdf.worker.min.js)으로 바꿔 둡니다.
         */
        private val PDFJS_WORKER_PATCH = """
;(function(){
  try {
    var lib = window.pdfjsLib;
    var opts = lib && lib.GlobalWorkerOptions;
    if (!opts) return;
    var local = new URL('vendor/pdf.worker.min.js', document.baseURI).href;
    var norm = function(v){
      if (v === null || v === undefined || v === '') return local;
      var s = String(v);
      if (/pdf\.worker(\.min)?\.js/i.test(s)) return local;
      return s;
    };
    var current = local;
    try {
      Object.defineProperty(opts, 'workerSrc', {
        configurable: true,
        enumerable: true,
        get: function(){ return current; },
        set: function(v){ current = norm(v); }
      });
      current = norm(opts.workerSrc);
    } catch (err) {
      try { opts.workerSrc = local; } catch (e2) {}
    }
  } catch (err) {}
})();
""".trimIndent()
        private val URL_SCHEME_REGEX = Regex("^[A-Za-z][A-Za-z0-9+.-]*:")
        private const val MAX_IMPORT_BYTES = 64L * 1024 * 1024
        private const val MAX_STORE_BYTES = 64 * 1024 * 1024
        private val CREAM_COLOR = 0xFFFBFAF1.toInt()

        // 앱 내부 화면 이동/모달 닫기를 먼저 시도하고, 처리되지 않았으면 false를 반환합니다.
        private const val BACK_SCRIPT =
            "(function(){try{return (window.__androidBack && window.__androidBack()) ? 'true' : 'false';}catch(e){return 'false';}})()"

        // window.print() 를 안드로이드 인쇄 창으로 넘깁니다(페이지가 뜰 때마다 한 번만 설치).
        private const val PRINT_OVERRIDE_SCRIPT =
            "(function(){try{if(window.__androidPrintHooked)return;window.__androidPrintHooked=true;" +
                "window.print=function(){try{if(window.AndroidBridge&&AndroidBridge.printPage){AndroidBridge.printPage();}}catch(e){}};" +
                "}catch(e){}})()"

        // 공유/열기로 받은 백업을 자바스크립트가 가져가게 합니다(있으면).
        private const val IMPORT_CHECK_SCRIPT =
            "(function(){try{window.__checkPendingImport && window.__checkPendingImport();}catch(e){}})()"
    }
}
