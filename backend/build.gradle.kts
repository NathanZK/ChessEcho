// Spring Boot's Gradle plugin brings older, vulnerable versions of these onto the build classpath.
buildscript {
    dependencies {
        constraints {
            classpath("com.fasterxml.jackson.core:jackson-core:2.21.7")
            classpath("com.fasterxml.jackson.core:jackson-databind:2.21.7")
            classpath("org.apache.commons:commons-lang3:3.21.0")
            classpath("org.apache.httpcomponents.client5:httpclient5:5.6.5")
            classpath("org.apache.httpcomponents.core5:httpcore5:5.4.4")
            classpath("org.apache.httpcomponents.core5:httpcore5-h2:5.4.4")
        }
    }
}

plugins {
    id("org.springframework.boot") version "3.5.16"
    id("io.spring.dependency-management") version "1.1.7"
    kotlin("jvm") version "2.1.0"
    kotlin("plugin.spring") version "2.1.0"
    kotlin("plugin.jpa") version "2.1.0"
    id("org.jlleitschuh.gradle.ktlint") version "12.2.0"
    id("info.solidsoft.pitest") version "1.15.0"
    id("io.gitlab.arturbosch.detekt") version "1.23.7"
}

group = "com.chessprobe"
version = "0.0.1-SNAPSHOT"

// Spring Boot's dependency-management BOM pins org.testcontainers artifacts to an
// older release (1.19.8) that is incompatible with Docker Engine 29+'s minimum
// supported client API version. Override the BOM property so the whole
// org.testcontainers dependency graph resolves consistently to the compatible
// version declared below, instead of only the directly-declared artifacts.
extra["testcontainers.version"] = "1.21.4"
extra["hibernate.version"] = "6.5.3.Final"

// Spring Boot BOM property overrides for security patches newer than the BOM's own versions.
extra["tomcat.version"] = "10.1.61"
extra["jackson-bom.version"] = "2.21.7"
extra["postgresql.version"] = "42.7.14"
extra["commons-lang3.version"] = "3.21.0"
extra["httpclient5.version"] = "5.6.5"
extra["httpcore5.version"] = "5.4.4"
extra["assertj.version"] = "3.27.7"
extra["json-smart.version"] = "2.5.2"
extra["xmlunit2.version"] = "2.10.0"
extra["log4j2.version"] = "2.25.5"
extra["artemis.version"] = "2.40.0"

// Testcontainers pulls in an old commons-compress, which the Spring Boot BOM does not manage.
dependencyManagement {
    dependencies {
        dependency("org.apache.commons:commons-compress:1.28.0")
    }
}

java {
    toolchain {
        languageVersion.set(JavaLanguageVersion.of(21))
    }
}

repositories {
    mavenCentral()
    maven { url = uri("https://jitpack.io") }
}

dependencies {
    implementation("org.springframework.boot:spring-boot-starter-web")
    implementation("org.springframework.boot:spring-boot-starter-validation")
    implementation("org.springframework.boot:spring-boot-starter-data-jpa")
    implementation("org.flywaydb:flyway-core")
    implementation("org.flywaydb:flyway-database-postgresql")
    implementation("com.fasterxml.jackson.module:jackson-module-kotlin")
    implementation("org.jetbrains.kotlin:kotlin-reflect")
    implementation("com.github.bhlangonijr:chesslib:1.3.7")
    implementation("org.springdoc:springdoc-openapi-starter-webmvc-ui:2.8.15")
    implementation("nl.cwts:networkanalysis:1.3.0")

    runtimeOnly("org.postgresql:postgresql")
    // The desktop build (profile `desktop`) stores its data in a SQLite file; the web application stays on PostgreSQL.
    implementation("org.xerial:sqlite-jdbc")
    implementation("org.hibernate.orm:hibernate-community-dialects")

    testImplementation("org.springframework.boot:spring-boot-starter-test")
    testImplementation("org.mockito.kotlin:mockito-kotlin:5.4.0")
    testImplementation("org.jetbrains.kotlin:kotlin-test-junit5")
    // Apache HttpClient5 backs TestRestTemplate so it can send the credentialed-CORS
    // preflight headers (Origin, Access-Control-Request-Method) that the JDK client drops.
    testImplementation("org.apache.httpcomponents.client5:httpclient5")
    testImplementation("org.testcontainers:postgresql:1.21.4")
    testImplementation("org.testcontainers:junit-jupiter:1.21.4")
    testImplementation("net.jqwik:jqwik-kotlin:1.8.5")
    testImplementation("com.tngtech.archunit:archunit-junit5:1.4.1")
    testImplementation("org.junit.platform:junit-platform-launcher")
    testRuntimeOnly("com.h2database:h2")
}

tasks.withType<Test> {
    useJUnitPlatform()
    jvmArgs("-Xmx2048m", "-XX:+UseG1GC")
    // The datasource password guard refuses boot without a password; test contexts
    // with no profile (WebMvc slices) need one. Not a real credential.
    environment("SPRING_DATASOURCE_PASSWORD", "test-only")
}

// The retrieval benchmark (#823) runs Stockfish for an hour or more: only its own task, started by hand, runs it.
tasks.named<Test>("test") {
    useJUnitPlatform { excludeTags("retrieval-benchmark") }
}

// The desktop build stores its data in SQLite. This runs the database-backed integration tests (the ones tagged
// `database`, which `test` runs on PostgreSQL) against the desktop build's SQLite configuration. Needs no Docker.
tasks.register<Test>("sqliteTest") {
    description = "Runs the database-backed integration tests on SQLite, the desktop build's engine."
    group = "verification"
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    useJUnitPlatform {
        includeTags("database")
        // Tests that assert PostgreSQL-specific mechanics (for example lock waits seen in pg_stat_activity).
        excludeTags("postgres-only")
    }
    systemProperty("chessprobe.test.database", "sqlite")
}

tasks.register<Test>("retrievalBenchmark") {
    description = "Builds a retrieval-benchmark dataset or runs the benchmark (RB_* environment variables)."
    group = "verification"
    testClassesDirs = sourceSets["test"].output.classesDirs
    classpath = sourceSets["test"].runtimeClasspath
    useJUnitPlatform { includeTags("retrieval-benchmark") }
    setJvmArgs(listOf("-Xmx6g", "-XX:+UseG1GC"))
    testLogging { showStandardStreams = true }
    outputs.upToDateWhen { false }
}

ktlint {
    version.set("1.4.1")
    verbose.set(true)
    outputToConsole.set(true)
}

pitest {
    pitestVersion.set("1.15.8")
    junit5PluginVersion.set("1.2.1")
    outputFormats.set(setOf("HTML", "XML"))
    timestampedReports.set(false)

    val targetClassesProp = providers.gradleProperty("pitest.targetClasses").orNull?.takeIf { it.isNotBlank() }
    val targetTestsProp = providers.gradleProperty("pitest.targetTests").orNull?.takeIf { it.isNotBlank() }

    val hasTargetClasses = targetClassesProp != null
    val hasTargetTests = targetTestsProp != null

    if (hasTargetClasses xor hasTargetTests) {
        throw InvalidUserDataException(
            "Both 'pitest.targetClasses' and 'pitest.targetTests' must be specified together, but only one was provided.",
        )
    }

    val (effectiveTargetClasses, effectiveTargetTests) =
        if (hasTargetClasses && hasTargetTests) {
            val parsedClasses = targetClassesProp!!.split(",").map { it.trim() }.filter { it.isNotEmpty() }
            if (parsedClasses.isEmpty()) {
                throw InvalidUserDataException(
                    "'pitest.targetClasses' was provided but contains no usable target patterns.",
                )
            }
            val parsedTests = targetTestsProp!!.split(",").map { it.trim() }.filter { it.isNotEmpty() }
            if (parsedTests.isEmpty()) {
                throw InvalidUserDataException(
                    "'pitest.targetTests' was provided but contains no usable target patterns.",
                )
            }
            parsedClasses to parsedTests
        } else {
            listOf(
                "com.chessprobe.service.AdaptivePuzzleSchedulingPolicy*",
                "com.chessprobe.service.EvaluationLossPolicy*",
            ) to
                listOf(
                    "com.chessprobe.service.AdaptivePuzzleSchedulingPolicyTest*",
                    "com.chessprobe.service.EvaluationLossPolicyTest*",
                )
        }

    targetClasses.set(effectiveTargetClasses)
    targetTests.set(effectiveTargetTests)
    // The retrieval benchmark (#823) needs Stockfish and RB_* settings; a broad targetTests must not pick it up.
    excludedTestClasses.set(setOf("com.chessprobe.benchmark.retrieval.RetrievalBenchmarkTask"))
    mutators.set(
        setOf(
            "CONDITIONALS_BOUNDARY",
            "INCREMENTS",
            "INVERT_NEGS",
            "MATH",
            "NEGATE_CONDITIONALS",
            "RETURNS",
            "VOID_METHOD_CALLS",
        ),
    )
}

detekt {
    toolVersion = "1.23.7"
    config.setFrom(files("$projectDir/config/detekt/detekt.yml"))
    buildUponDefaultConfig = false
}

tasks.named<io.gitlab.arturbosch.detekt.Detekt>("detektMain") {
    baseline.set(file("$projectDir/config/detekt/baseline-main.xml"))
}

tasks.named<io.gitlab.arturbosch.detekt.DetektCreateBaselineTask>("detektBaselineMain") {
    baseline.set(file("$projectDir/config/detekt/baseline-main.xml"))
}

tasks.named<io.gitlab.arturbosch.detekt.Detekt>("detektTest") {
    baseline.set(file("$projectDir/config/detekt/baseline-test.xml"))
}

tasks.named<io.gitlab.arturbosch.detekt.DetektCreateBaselineTask>("detektBaselineTest") {
    baseline.set(file("$projectDir/config/detekt/baseline-test.xml"))
}

// Spring Boot dependency-management plugin overrides Kotlin compiler dependencies in the
// detekt configuration to Spring Boot's BOM version (2.0.0). Restore Detekt's compiled version
// (2.0.10) for its dedicated execution configuration per https://detekt.dev/docs/gettingstarted/gradle#dependencies
configurations.matching { it.name == "detekt" }.all {
    resolutionStrategy.eachDependency {
        if (requested.group == "org.jetbrains.kotlin") {
            useVersion(
                io.gitlab.arturbosch.detekt
                    .getSupportedKotlinVersion(),
            )
        }
    }
}

tasks.named("check") {
    dependsOn("detektMain", "detektTest")
}

// Disable untyped detekt task so check executes type-resolved detektMain and detektTest
tasks.named("detekt") {
    enabled = false
}
