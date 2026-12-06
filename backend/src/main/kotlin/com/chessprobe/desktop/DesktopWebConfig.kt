package com.chessprobe.desktop

import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.chessprobe.web.SessionAuthenticationFilter
import com.chessprobe.web.SessionCookieWriter
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.web.servlet.FilterRegistrationBean
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.springframework.core.Ordered
import org.springframework.core.io.FileSystemResource
import org.springframework.core.io.Resource
import org.springframework.http.CacheControl
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.web.filter.OncePerRequestFilter
import org.springframework.web.servlet.HandlerInterceptor
import org.springframework.web.servlet.config.annotation.InterceptorRegistry
import org.springframework.web.servlet.config.annotation.ResourceHandlerRegistry
import org.springframework.web.servlet.config.annotation.ViewControllerRegistry
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer
import org.springframework.web.servlet.resource.PathResourceResolver
import org.springframework.web.util.ServletRequestPathUtils
import org.springframework.web.util.pattern.PathPatternParser
import java.io.File
import java.nio.file.Files
import java.nio.file.Paths
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * The desktop build's web layer: who may call the local server, how the one local user is signed in, and
 * where the interface is served from. Present only under the `desktop` profile.
 *
 * The threat is a web page in the user's ordinary browser, or another device, reaching this server. So:
 * the listener is bound to `127.0.0.1` (see `application-desktop.yml`); [DesktopRequestGuardFilter] refuses
 * requests whose `Host` or `Origin` is not this server, which defeats DNS rebinding and cross-site requests;
 * and [DesktopApiGuardInterceptor] requires the per-launch secret, which only the desktop shell's window
 * holds, on every request that Spring routes under `/api`. Other programs running as the same user can read
 * the data directory anyway and are outside this boundary.
 */
@Configuration(proxyBeanMethods = false)
@Profile(DesktopEnvironmentPostProcessor.PROFILE)
class DesktopWebConfig(
    private val identitySessionService: IdentitySessionService,
    private val sessionCookieWriter: SessionCookieWriter,
    @Value("\${chessprobe.desktop.launch-secret:}") launchSecret: String,
    @Value("\${chessprobe.desktop.ui-dir:}") private val uiDirectory: String,
) : WebMvcConfigurer {
    private val launchSecret: String =
        launchSecret.takeIf { it.length >= MIN_SECRET_LENGTH }
            ?: throw DesktopFatalException("ChessProbe has to be started from its own application, not directly.")

    /** The request guard, ahead of every other filter. */
    @Bean
    fun desktopRequestGuardFilter(): FilterRegistrationBean<DesktopRequestGuardFilter> =
        FilterRegistrationBean(DesktopRequestGuardFilter()).apply { order = Ordered.HIGHEST_PRECEDENCE }

    /**
     * Limits the session filter to `/api`. Registered for every path, as it is in the web application, it would
     * open a write transaction (the sliding session expiry) for each static file of the interface, and each of
     * those would queue behind SQLite's single writer.
     */
    @Bean
    fun desktopSessionFilterRegistration(filter: SessionAuthenticationFilter): FilterRegistrationBean<SessionAuthenticationFilter> =
        FilterRegistrationBean(filter).apply { addUrlPatterns("/api/*") }

    override fun addInterceptors(registry: InterceptorRegistry) {
        // Interceptors match on the path Spring routes by, so no spelling of a URL can reach an /api
        // controller without passing them.
        registry
            .addInterceptor(DesktopApiGuardInterceptor(launchSecret))
            .addPathPatterns("/api/**")
            .order(Ordered.HIGHEST_PRECEDENCE)
        registry
            .addInterceptor(DesktopSessionInterceptor(DesktopLocalSession(identitySessionService), sessionCookieWriter))
            .addPathPatterns("/api/**")
            .order(Ordered.HIGHEST_PRECEDENCE + 1)
    }

    /**
     * Serves the exported interface from `chessprobe.desktop.ui-dir`. Hashed assets under `/_next/static` are
     * immutable; everything else is revalidated on each load, so a new version is picked up after an update.
     *
     * @throws DesktopFatalException when the directory is configured but has no `index.html`.
     */
    override fun addResourceHandlers(registry: ResourceHandlerRegistry) {
        if (uiDirectory.isBlank()) return
        val root = Paths.get(uiDirectory).toAbsolutePath().normalize()
        if (!Files.isRegularFile(root.resolve(INDEX))) {
            throw DesktopFatalException("ChessProbe's application files are incomplete. Install ChessProbe again.")
        }
        val location = FileSystemResource(root.toString() + File.separator)
        registry
            .addResourceHandler("/_next/static/**")
            .addResourceLocations(FileSystemResource(root.resolve("_next").resolve("static").toString() + File.separator))
            .setCacheControl(CacheControl.maxAge(IMMUTABLE_DAYS, TimeUnit.DAYS).cachePublic().immutable())
        registry
            .addResourceHandler("/**")
            .addResourceLocations(location)
            .setCacheControl(CacheControl.noCache())
            .resourceChain(false)
            .addResolver(ExportedPageResolver())
    }

    override fun addViewControllers(registry: ViewControllerRegistry) {
        if (uiDirectory.isNotBlank()) registry.addViewController("/").setViewName("forward:/$INDEX")
    }

    private companion object {
        const val MIN_SECRET_LENGTH = 32
        const val IMMUTABLE_DAYS = 365L
        const val INDEX = "index.html"
    }
}

/**
 * Finds the file for a page of the static export: `/login` and `/login/` are `login/index.html` (the export
 * uses trailing slashes) or `login.html`. Anything that is not a file under the interface directory is a 404.
 */
class ExportedPageResolver : PathResourceResolver() {
    override fun getResource(
        resourcePath: String,
        location: Resource,
    ): Resource? {
        val page = resourcePath.trimEnd('/')
        if (page.isEmpty()) return super.getResource("index.html", location)
        return sequenceOf(resourcePath, "$page/index.html", "$page.html").firstNotNullOfOrNull { super.getResource(it, location) }
    }
}

/**
 * Refuses requests addressed to, or sent from, somewhere other than this server, whatever their path.
 *
 * - `Host` must be `127.0.0.1:<port>` or `localhost:<port>` for the port the request arrived on. A page that
 *   reaches this server through DNS rebinding sends its own host name here.
 * - `Origin`, when present, must be this server. Browsers add it to cross-site requests.
 *
 * Refusals are `403` with a short JSON body and never reach a controller. Every response also forbids being
 * framed by another page and content-type sniffing.
 */
class DesktopRequestGuardFilter : OncePerRequestFilter() {
    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        response.setHeader("X-Frame-Options", "DENY")
        response.setHeader("X-Content-Type-Options", "nosniff")
        val hosts = setOf("127.0.0.1:${request.localPort}", "localhost:${request.localPort}")
        val refusal =
            when {
                request.getHeader("Host")?.lowercase() !in hosts -> "This address is not ChessProbe's."
                !originAllowed(request.getHeader("Origin"), hosts) -> "Requests from other sites are not accepted."
                else -> null
            }
        if (refusal == null) {
            filterChain.doFilter(request, response)
        } else {
            DesktopRefusal.write(response, HttpStatus.FORBIDDEN, refusal)
        }
    }

    private fun originAllowed(
        origin: String?,
        hosts: Set<String>,
    ): Boolean = origin == null || origin.lowercase().removePrefix("http://") in hosts
}

/**
 * Requires the launch secret, in the `CHESSPROBE_LAUNCH` cookie, on every request Spring routes under `/api`,
 * and answers `404` for registration and password sign-in: there are no accounts to create or sign in to.
 *
 * It is an interceptor, not a servlet filter, on purpose. A filter sees the URL as the client wrote it, and
 * `/%61pi/me` or `/api;x/me` do not look like `/api/` there although Spring routes both to the API. An
 * interceptor is matched against the same parsed path as the controllers.
 */
class DesktopApiGuardInterceptor(
    launchSecret: String,
) : HandlerInterceptor {
    private val secret = launchSecret.toByteArray()
    private val accountEndpoints =
        listOf(PathPatternParser.defaultInstance.parse("/api/register"), PathPatternParser.defaultInstance.parse("/api/login"))

    override fun preHandle(
        request: HttpServletRequest,
        response: HttpServletResponse,
        handler: Any,
    ): Boolean {
        val presented = request.cookies?.firstOrNull { it.name == LAUNCH_COOKIE }?.value
        if (presented == null || !MessageDigest.isEqual(presented.toByteArray(), secret)) {
            DesktopRefusal.write(response, HttpStatus.FORBIDDEN, "This request did not come from ChessProbe.")
            return false
        }
        val path = ServletRequestPathUtils.parseAndCache(request).pathWithinApplication()
        if (accountEndpoints.any { it.matches(path) }) {
            DesktopRefusal.write(response, HttpStatus.NOT_FOUND, "ChessProbe on this computer has no accounts to sign in to.")
            return false
        }
        return true
    }

    /** The cookie the desktop shell sets on its window. */
    companion object {
        /** Name of the cookie carrying the per-launch secret. */
        const val LAUNCH_COOKIE = "CHESSPROBE_LAUNCH"
    }
}

/** The body of a request the desktop build refuses: the same shape as the API's own errors. */
internal object DesktopRefusal {
    fun write(
        response: HttpServletResponse,
        status: HttpStatus,
        reason: String,
    ) {
        response.status = status.value()
        response.contentType = MediaType.APPLICATION_JSON_VALUE
        response.writer.write("""{"error":"${status.name}","details":["$reason"]}""")
    }
}

/**
 * The session of the one local user, created on first use. The user is an ordinary account whose identity is
 * `desktop-local` / `local-user`; there is no password and no sign-in screen.
 */
class DesktopLocalSession(
    private val identitySessionService: IdentitySessionService,
) {
    private var cached: EstablishedSession? = null

    /**
     * The current session, re-issued if the cached one has expired or been revoked (for example by a sign-out
     * request). Synchronized so that the first page load, which sends several requests at once, creates one.
     */
    @Synchronized
    fun current(): EstablishedSession {
        val existing = cached
        if (existing != null && identitySessionService.resolveSession(existing.rawSecret) != null) return existing
        return identitySessionService.establishSession(LOCAL_USER, devPrincipal = false).also { cached = it }
    }

    private companion object {
        val LOCAL_USER = VerifiedIdentityClaims(issuer = "desktop-local", subject = "local-user")
    }
}

/**
 * Signs every `/api` request in as the local user. A request that already carries a valid session cookie was
 * resolved by [SessionAuthenticationFilter]; any other request gets the local session attached and its cookie
 * set, so the interface never sees an unauthenticated response.
 */
class DesktopSessionInterceptor(
    private val localSession: DesktopLocalSession,
    private val sessionCookieWriter: SessionCookieWriter,
) : HandlerInterceptor {
    override fun preHandle(
        request: HttpServletRequest,
        response: HttpServletResponse,
        handler: Any,
    ): Boolean {
        if (request.getAttribute(SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE) == null) {
            val session = localSession.current()
            request.setAttribute(SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, session.principal)
            sessionCookieWriter.writeSessionCookie(response, session)
        }
        return true
    }
}
