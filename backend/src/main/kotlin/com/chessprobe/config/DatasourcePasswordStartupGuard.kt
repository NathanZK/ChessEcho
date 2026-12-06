package com.chessprobe.config

import org.springframework.boot.SpringApplication
import org.springframework.boot.env.EnvironmentPostProcessor
import org.springframework.core.Ordered
import org.springframework.core.env.ConfigurableEnvironment

/**
 * Fail-closed guard for the database password. `application.yml` carries no
 * default, so outside the development profiles boot aborts unless
 * `SPRING_DATASOURCE_PASSWORD` supplies one. It runs as an EnvironmentPostProcessor
 * (registered in META-INF/spring.factories) so it fails before any datasource,
 * Flyway or Hibernate bean touches the database. It runs last among the processors
 * so the application.yml and profile-specific config are already loaded.
 */
class DatasourcePasswordStartupGuard :
    EnvironmentPostProcessor,
    Ordered {
    override fun postProcessEnvironment(
        environment: ConfigurableEnvironment,
        application: SpringApplication,
    ) {
        val active = environment.activeProfiles.toSet()
        if (ALLOWLISTED_PROFILES.any { it in active }) {
            return
        }
        if (environment.getProperty("spring.datasource.password").isNullOrBlank()) {
            throw IllegalStateException(
                "SPRING_DATASOURCE_PASSWORD must be set outside profiles $ALLOWLISTED_PROFILES; " +
                    "active profiles=$active. Refusing to start.",
            )
        }
    }

    override fun getOrder(): Int = Ordered.LOWEST_PRECEDENCE

    /** Profiles exempt from the password check (`test` is not); under other profiles a blank password aborts boot. */
    companion object {
        private val ALLOWLISTED_PROFILES = listOf("dev", "local", "desktop")
    }
}
