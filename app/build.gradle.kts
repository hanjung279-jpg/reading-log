plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readinglog.app"
    compileSdk = 34

    defaultConfig {
        // v4.3.3 북쑥: AI 표지 검색(br425) 대체 방법(묶음 사진 검색 + 다른 AI 열기)을 하나의 접이식 영역으로 묶어
        // 기본은 접힘 상태로 두고 작업 중 펼침 상태를 유지합니다(D.altOpen). 등록 완료·이미 등록됨 도서도
        // '다시 선택·수정'(unlockRow)과 '표지 후보 바꾸기'(nextCover)로 다시 선택해 기존 책의 표지를 교체 저장할 수 있습니다.
        // 기존 v4.3.2 이하 기능은 그대로 유지합니다.
        // applicationId 는 기존 '북쑥' 앱과 같아야 데이터 손실 없이 덮어쓰기 업데이트됩니다.
        applicationId = "com.bookssuk.readinglog"
        minSdk = 24
        targetSdk = 34
        versionCode = 13
        versionName = "4.3.3"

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
