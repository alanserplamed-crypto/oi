plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.parentalplatform.child"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.parentalplatform.child"
        minSdk = 26          // Android 8.0: notification channels, foreground services
        targetSdk = 36
        versionCode = 4
        versionName = "0.3.0"
        // Default server for the pairing screen; can be changed by the guardian when pairing.
        buildConfigField("String", "DEFAULT_SERVER", "\"${project.findProperty("ppServer") ?: "https://"}\"")
    }

    buildTypes {
        debug {
            // Debug builds allow cleartext http for LAN testing (see res/xml/network_security_debug.xml).
            manifestPlaceholders["networkSecurityConfig"] = "@xml/network_security_debug"
        }
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            manifestPlaceholders["networkSecurityConfig"] = "@xml/network_security_release"
        }
    }
    buildFeatures { buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    testOptions { unitTests.isReturnDefaultValues = true }
}

dependencies {
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    // libwebrtc packaged by GetStream (org.webrtc API; Google no longer publishes official Android artifacts).
    implementation("io.getstream:stream-webrtc-android:1.3.10")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
