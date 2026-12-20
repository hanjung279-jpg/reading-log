plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readinglog.app"
    compileSdk = 34

    defaultConfig {
        // v1.0.3 북쑥: 주간학습안내 PDF 의 일부 칸(준비물·수업·가정통신)이 비어 있어도 자동 등록을
        // 중단하지 않고, 5일 전체에 수업·준비물·알림이 하나도 없을 때만 중단합니다.
        // 주차 표기가 없는 PDF 는 'M월 D일 주'로 표시하고, 같은 PDF 를 다시 골라도 반응하도록
        // 파일 입력값을 비웁니다.
        // v1.0.2: PDF.js 3.11.174 내장(assets/vendor)·CDN 요청 가로채기·workerSrc 동일 출처 고정,
        // 문서 선택 인텐트 읽기 권한 플래그.
        // applicationId 는 v1.0.0~v1.0.2 와 같아야 기존 '북쑥' 앱 위에 데이터 손실 없이 업데이트됩니다.
        applicationId = "com.bookssuk.readinglog"
        minSdk = 24
        targetSdk = 34
        versionCode = 4
        versionName = "1.0.3"

        vectorDrawables {
            useSupportLibrary = true
        }
    }

    // 고정 서명 키: 이 키로 서명한 APK 는 이후 버전도 앱 삭제 없이 덮어쓰기 업데이트됩니다.
    // (v3.2.0 이전 APK 는 GitHub Actions 가 매번 새 디버그 키로 서명해 서명이 달랐습니다.)
    signingConfigs {
        create("wood") {
            storeFile = file("wood-release.p12")
            storeType = "PKCS12"
            storePassword = "woodlib32-fixed-sign-2026"
            keyAlias = "woodlibrary"
            keyPassword = "woodlib32-fixed-sign-2026"
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("wood")
        }
        release {
            signingConfig = signingConfigs.getByName("wood")
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        buildConfig = false
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.9.0")
    implementation("androidx.webkit:webkit:1.11.0")
}
