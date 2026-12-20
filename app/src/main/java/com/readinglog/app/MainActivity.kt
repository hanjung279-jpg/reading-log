package com.readinglog.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ContentUris
import android.content.ContentValues
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.print.PrintAttributes
import android.print.PrintManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.provider.OpenableColumns
import android.util.Base64
import android.util.Log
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
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.Executors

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
    private lateinit var assetLoader: WebViewAssetLoader
    private val httpExecutor = Executors.newFixedThreadPool(2)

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
        setContentView(webView)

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
                return assetLoader.shouldInterceptRequest(request.url)
            }

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                if (url.host == ASSETS_HOST) return false
                return openExternally(url.toString())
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
                    val documentIntent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    val contentIntent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    Intent.createChooser(documentIntent, "파일 선택").apply {
                        putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(contentIntent))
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
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    Intent.createChooser(galleryIntent, "사진 선택").apply {
                        if (cameraIntent != null) {
                            putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(cameraIntent))
                        }
                    }
                }
                if (launchChooser(target)) return true
                if (!imageOnly) {
                    // 문서 선택기(ACTION_OPEN_DOCUMENT)를 열 앱이 없을 때만 예전 방식으로.
                    val legacyIntent = Intent.createChooser(Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        if (multiple) putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }, "파일 선택")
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

    private fun startPrint() {
        if (isFinishing || isDestroyed) return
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
            val adapter = webView.createPrintDocumentAdapter("북쑥 인쇄")
            printManager.print("북쑥", adapter, attributes)
        } catch (e: Exception) {
            Log.e(TAG, "print failed", e)
            Toast.makeText(this, "인쇄 화면을 열지 못했습니다.", Toast.LENGTH_SHORT).show()
        }
    }

    private fun openExternally(url: String): Boolean {
        return try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
            true
        } catch (e: ActivityNotFoundException) {
            false
        }
    }

    /**
     * assets 폴더를 그대로 제공하되, .wasm 파일은 application/wasm 으로 응답해
     * WebAssembly.instantiateStreaming 이 정상 동작하도록 합니다.
     */
    private fun wasmAwareAssetHandler(): WebViewAssetLoader.PathHandler {
        val assetsHandler = WebViewAssetLoader.AssetsPathHandler(this)
        return object : WebViewAssetLoader.PathHandler {
            override fun handle(path: String): WebResourceResponse? {
                val response = assetsHandler.handle(path) ?: return null
                if (path.endsWith(".wasm", ignoreCase = true)) {
                    return WebResourceResponse("application/wasm", "UTF-8", response.data)
                }
                return response
            }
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

        /** 외부 링크(도서 검색 등)를 기본 브라우저로 엽니다. */
        @JavascriptInterface
        fun openUrl(url: String) {
            runOnUiThread {
                if (!openExternally(url)) {
                    Toast.makeText(this@MainActivity, "링크를 열 수 없습니다.", Toast.LENGTH_SHORT).show()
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
        private const val VERSION_NAME = "1.0.0"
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
