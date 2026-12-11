import java.util.Properties

plugins {
    id("com.android.application")
}

// Signing. The keystore never lives in this repository: CI writes it from a
// secret into android/keystore.jks, and .gitignore keeps *.jks out of git.
// When it is absent the release signing config is simply not created, and the
// workflow builds a debug APK rather than an unsigned release that no phone
// would install.
val keystoreFile = rootProject.file("keystore.jks")
val keystoreProps = Properties().apply {
    val f = rootProject.file("keystore.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}

fun secret(key: String): String? =
    (System.getenv(key) ?: keystoreProps.getProperty(key))?.takeIf { it.isNotBlank() }

val canSignRelease = keystoreFile.exists() &&
    secret("KEYSTORE_PASSWORD") != null &&
    secret("KEY_ALIAS") != null &&
    secret("KEY_PASSWORD") != null

android {
    namespace = "in.oakcraft.ims"
    compileSdk = 36

    defaultConfig {
        applicationId = "in.oakcraft.ims"
        minSdk = 24
        targetSdk = 36
        versionCode = (project.findProperty("versionCode") as String? ?: "1").toInt()
        versionName = project.findProperty("versionName") as String? ?: "0.9.0"

        // The site the app shows, read at build time so no URL is hardcoded
        // in the Java source.
        val url = project.findProperty("appUrl") as String?
            ?: "https://weboakcraft.github.io/Inventory_Management/"
        buildConfigField("String", "APP_URL", "\"$url\"")
    }

    if (canSignRelease) {
        signingConfigs {
            create("release") {
                storeFile = keystoreFile
                storePassword = secret("KEYSTORE_PASSWORD")
                keyAlias = secret("KEY_ALIAS")
                keyPassword = secret("KEY_PASSWORD")
                // v2/v3 is what modern Android verifies; v1 keeps Android 7
                // (minSdk 24) able to install it.
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
            if (canSignRelease) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // Play wants a bundle; the GitHub release wants one installable file.
    // Splitting would break "one APK anyone can install", so it stays off.
    bundle {
        language.enableSplit = false
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}

dependencies {
    // Each version is the newest whose AAR metadata declares
    // minCompileSdk <= 36, checked against the published .aar rather than
    // assumed. core 1.19.1 was pinned here first and broke the build: it
    // declares minCompileSdk=37 and needs AGP 9.1.0, so checkAarMetadata
    // failed before anything compiled.
    implementation("androidx.appcompat:appcompat:1.8.0")        // minCompileSdk 34
    implementation("androidx.core:core:1.18.0")                 // minCompileSdk 36
    implementation("androidx.core:core-splashscreen:1.2.0")     // minCompileSdk 35
    implementation("androidx.webkit:webkit:1.18.0")             // minCompileSdk 33
}

// Printed in the CI log so a build can never silently come out unsigned.
tasks.register("reportSigning") {
    val signing = canSignRelease
    doLast {
        println(
            if (signing) "SIGNING: release keystore found"
            else "SIGNING: no keystore - release builds would be unsigned"
        )
    }
}
