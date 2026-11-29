package com.chessprobe.architecture

import com.tngtech.archunit.core.importer.ImportOption
import com.tngtech.archunit.junit.AnalyzeClasses
import com.tngtech.archunit.junit.ArchTest
import com.tngtech.archunit.lang.ArchRule
import com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses

/**
 * Bytecode-only package boundary rules (issue #843). No Spring context is started.
 *
 * Packages are fully qualified on purpose: `..similarity..` would also match
 * `com.chessprobe.service.similarity`. Kotlin synthetic classes (`*Kt`, companions,
 * lambdas) belong to their package and are checked like any other class.
 *
 * Blind spot: Kotlin inlines `const val` values, so reading another package's constant leaves
 * no bytecode dependency (e.g. `GameService` reading `SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE`).
 */
@AnalyzeClasses(
    packages = ["com.chessprobe"],
    importOptions = [ImportOption.DoNotIncludeTests::class, ImportOption.DoNotIncludeJars::class],
)
class ArchitectureBoundaryTest {
    @ArchTest
    val similarityIsPure: ArchRule =
        noClasses()
            .that()
            .resideInAPackage("com.chessprobe.similarity..")
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage(
                "org.springframework..",
                "jakarta.persistence..",
                "com.chessprobe.repository..",
                "com.chessprobe.controller..",
                "com.chessprobe.web..",
                "com.chessprobe.service..",
            ).because("docs/tech-spec.md: the similarity subsystem is pure domain indexing and scoring")

    @ArchTest
    val domainDoesNotDependOnApplicationLayers: ArchRule =
        noClasses()
            .that()
            .resideInAPackage("com.chessprobe.domain..")
            .should()
            .dependOnClassesThat()
            .resideInAnyPackage("com.chessprobe.service..", "com.chessprobe.controller..", "com.chessprobe.web..")

    @ArchTest
    val servicesDoNotDependOnWeb: ArchRule =
        noClasses()
            .that()
            .resideInAPackage("com.chessprobe.service..")
            .should()
            .dependOnClassesThat()
            .resideInAPackage("com.chessprobe.web..")

    @ArchTest
    val controllersDoNotAccessRepositories: ArchRule =
        noClasses()
            .that()
            .resideInAPackage("com.chessprobe.controller..")
            .should()
            .dependOnClassesThat()
            .resideInAPackage("com.chessprobe.repository..")
            .because("controllers delegate persistence and use-case operations to services")

    @ArchTest
    val repositoriesDoNotDependOnServices: ArchRule =
        noClasses()
            .that()
            .resideInAPackage("com.chessprobe.repository..")
            .should()
            .dependOnClassesThat()
            .resideInAPackage("com.chessprobe.service..")
}
