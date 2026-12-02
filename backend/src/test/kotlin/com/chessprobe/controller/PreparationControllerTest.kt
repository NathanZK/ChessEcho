package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.similarity.PreparationProgress
import com.chessprobe.service.similarity.PreparationState
import com.chessprobe.service.similarity.SimilarityPreparationService
import com.chessprobe.web.SessionAuthenticationFilter
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Test
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.util.UUID

class PreparationControllerTest {
    private val preparationService: SimilarityPreparationService = mock()
    private val accountOwnershipService: AccountOwnershipService = mock()
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testuser")
    private val principal = AuthenticatedPrincipal(UUID.randomUUID(), devPrincipal = false)

    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(PreparationController(preparationService, accountOwnershipService))
            .setControllerAdvice(GlobalExceptionHandler())
            .setMessageConverters(MappingJackson2HttpMessageConverter(jacksonObjectMapper().findAndRegisterModules()))
            .build()

    private fun signedIn() = get("/api/similarity/preparation").requestAttr(SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, principal)

    @Test
    fun `a signed-in owner reads the progress of their account`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenReturn(account)
        whenever(preparationService.progress(account.id)).thenReturn(PreparationProgress(PreparationState.RUNNING, 120, 300))

        mockMvc
            .perform(signedIn().param("accountId", account.id.toString()))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.state").value("RUNNING"))
            .andExpect(jsonPath("$.preparedPositions").value(120))
            .andExpect(jsonPath("$.totalPositions").value(300))
    }

    @Test
    fun `a guest reads progress by username`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull())).thenReturn(account)
        whenever(preparationService.progress(account.id)).thenReturn(PreparationProgress(PreparationState.READY, 0, 0))

        mockMvc
            .perform(get("/api/similarity/preparation").param("platform", "CHESS_COM").param("username", "testuser"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.state").value("READY"))
    }

    @Test
    fun `an account the user is not connected to is forbidden`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenThrow(ForbiddenAccountException())

        mockMvc.perform(signedIn().param("accountId", account.id.toString())).andExpect(status().isForbidden)
    }

    @Test
    fun `an unknown account is not found`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(account.id), eq(principal))).thenThrow(AccountNotFoundException("nope"))

        mockMvc.perform(signedIn().param("accountId", account.id.toString())).andExpect(status().isNotFound)
    }

    @Test
    fun `a guest cannot select by accountId`() {
        mockMvc.perform(get("/api/similarity/preparation").param("accountId", account.id.toString())).andExpect(status().isUnauthorized)
    }

    @Test
    fun `a signed-in user must select by accountId, not username`() {
        mockMvc.perform(signedIn().param("username", "testuser")).andExpect(status().isBadRequest)
    }

    @Test
    fun `no selector and an unknown platform are bad requests`() {
        mockMvc.perform(get("/api/similarity/preparation")).andExpect(status().isBadRequest)
        mockMvc
            .perform(get("/api/similarity/preparation").param("platform", "LICHESS").param("username", "testuser"))
            .andExpect(status().isBadRequest)
    }
}
