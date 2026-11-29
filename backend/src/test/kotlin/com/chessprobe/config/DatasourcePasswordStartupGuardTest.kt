package com.chessprobe.config

import org.junit.jupiter.api.Assertions.assertDoesNotThrow
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.springframework.boot.SpringApplication
import org.springframework.core.env.ConfigurableEnvironment
import org.springframework.mock.env.MockEnvironment

class DatasourcePasswordStartupGuardTest {
    // MockEnvironment has no system-environment source, so the test JVM's
    // SPRING_DATASOURCE_PASSWORD (set in build.gradle.kts) cannot leak into these cases.
    private fun environment(
        profiles: Array<String>,
        datasourcePassword: String?,
    ): ConfigurableEnvironment {
        val environment = MockEnvironment()
        environment.setActiveProfiles(*profiles)
        if (datasourcePassword != null) {
            environment.setProperty("spring.datasource.password", datasourcePassword)
        }
        return environment
    }

    private fun postProcess(
        profiles: Array<String>,
        datasourcePassword: String?,
    ) {
        DatasourcePasswordStartupGuard().postProcessEnvironment(
            environment(profiles, datasourcePassword),
            SpringApplication(),
        )
    }

    @Test
    fun `default profile without a datasource password aborts boot`() {
        assertThrows(IllegalStateException::class.java) { postProcess(arrayOf(), datasourcePassword = null) }
    }

    @Test
    fun `production profile without a datasource password aborts boot`() {
        assertThrows(IllegalStateException::class.java) { postProcess(arrayOf("production"), datasourcePassword = "") }
    }

    @Test
    fun `blank datasource password aborts boot`() {
        assertThrows(IllegalStateException::class.java) { postProcess(arrayOf(), datasourcePassword = "   ") }
    }

    @Test
    fun `test profile without a datasource password aborts boot`() {
        assertThrows(IllegalStateException::class.java) { postProcess(arrayOf("test"), datasourcePassword = null) }
    }

    @Test
    fun `default profile with a datasource password permits boot`() {
        assertDoesNotThrow { postProcess(arrayOf(), datasourcePassword = "supplied-by-deployment") }
    }

    @Test
    fun `local and dev profiles without a datasource password permit boot`() {
        assertDoesNotThrow { postProcess(arrayOf("local"), datasourcePassword = null) }
        assertDoesNotThrow { postProcess(arrayOf("dev"), datasourcePassword = null) }
    }
}
