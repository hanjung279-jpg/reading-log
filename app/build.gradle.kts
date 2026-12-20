plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readinglog.app"
    compileSdk = 34

    defaultConfig {
        // v1.0.0 북쑥: 기존 '우드 라이브러리'(com.readinglog.app)·'BookTok'(com.booktok.readinglog) 과
        // 별도 앱으로 설치되도록 패키지명만 분리합니다. namespace(코드 패키지)는 그대로 둡니다.
        applicationId = "com.bookssuk.readinglog"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"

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
