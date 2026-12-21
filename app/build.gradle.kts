plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.readinglog.app"
    compileSdk = 34

    defaultConfig {
        // v4.3.4 북쑥: AI 표지 검색(br425) 결과 카드에서 'AI 제안 AR'·'AI 출처' 안내를 화면에서 삭제(파싱은 유지).
        // 독서 등록 보완: 읽을 책(KEY_SHELF)에만 있던 책도 '오늘 읽은 책'으로 등록하면 KEY_BOOK·오늘 날짜(updateDay)에
        // 새로 등록하고 읽을 책의 빈 정보를 보완하며, 읽은 책(KEY_BOOK)에만 있던 책도 '읽을 책장'에 추가·보완할 수 있습니다.
        // 등록이 실패 없이 끝나면 촬영 사진·검색 결과·붙여넣기 칸을 초기화해 사진 1번부터 새로 검색합니다(실패 시 원인 표시).
        // 기존 v4.3.3(대체 방법 접기·표지 재선택) 이하 기능은 그대로 유지합니다.
        // applicationId 는 기존 '북쑥' 앱과 같아야 데이터 손실 없이 덮어쓰기 업데이트됩니다.
        applicationId = "com.bookssuk.readinglog"
        minSdk = 24
        targetSdk = 34
        versionCode = 14
        versionName = "4.3.4"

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
