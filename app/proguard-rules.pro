# 기본 ProGuard 규칙 (minify 비활성 상태이므로 참고용)
# 자바스크립트 인터페이스로 노출된 메서드는 이름이 유지되어야 합니다.
-keepclassmembers class com.readinglog.app.MainActivity$AndroidBridge {
    public *;
}
-keepattributes JavascriptInterface
