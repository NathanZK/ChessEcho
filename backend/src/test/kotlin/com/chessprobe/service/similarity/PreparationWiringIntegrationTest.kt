package com.chessprobe.service.similarity

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.controller.GlobalExceptionHandler
import com.chessprobe.controller.PreparationController
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.web.SessionAuthenticationFilter
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertSame
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.context.TestPropertySource
import org.springframework.test.util.ReflectionTestUtils
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders

/** #929 / #908 wiring through the real Spring context and the real ownership rules. */
@TestPropertySource(properties = ["chessprobe.continuation.precompute-timeout-ms=7000"])
class PreparationWiringIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var coordinator: DynamicContinuationCoordinator

    @Autowired
    private lateinit var concurrencyManager: SimilarityConcurrencyManager

    @Autowired
    private lateinit var preparationService: SimilarityPreparationService

    @Autowired
    private lateinit var accountOwnershipService: AccountOwnershipService

    @Test
    fun `the coordinator reads the configured allowance and is gated by the shared concurrency manager`() {
        assertEquals(7000L, ReflectionTestUtils.getField(coordinator, "precomputeTimeoutMs"))
        assertSame(concurrencyManager, ReflectionTestUtils.getField(coordinator, "concurrencyManager"))
    }

    @Test
    fun `only a user connected to the account can read its preparation`() {
        val owner = createTestUser()
        val stranger = createTestUser()
        val account = createTestAccount(user = owner)
        val mockMvc =
            MockMvcBuilders
                .standaloneSetup(PreparationController(preparationService, accountOwnershipService))
                .setControllerAdvice(GlobalExceptionHandler())
                .setMessageConverters(MappingJackson2HttpMessageConverter(jacksonObjectMapper().findAndRegisterModules()))
                .build()

        fun request(user: com.chessprobe.domain.AppUser) =
            get("/api/similarity/preparation")
                .param("accountId", account.id.toString())
                .requestAttr(SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, AuthenticatedPrincipal(user.id, devPrincipal = false))

        try {
            mockMvc.perform(request(stranger)).andExpect(status().isForbidden)
            mockMvc
                .perform(request(owner))
                .andExpect(status().isOk)
                .andExpect(jsonPath("$.state").value("READY"))
                .andExpect(jsonPath("$.totalPositions").value(0))
        } finally {
            cleanTenantData(userId = owner.id, accountId = account.id)
            cleanTenantData(userId = stranger.id)
        }
    }
}
