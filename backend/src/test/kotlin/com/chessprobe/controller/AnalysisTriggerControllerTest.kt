package com.chessprobe.controller

import com.chessprobe.domain.AsyncJob
import com.chessprobe.service.AnalysisNotTriggerableException
import com.chessprobe.service.AnalysisTriggerService
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.auth.IdentitySessionService
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.context.properties.EnableConfigurationProperties
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.context.annotation.Import
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.post
import java.util.UUID

@WebMvcTest(AnalysisTriggerController::class)
@Import(com.chessprobe.web.SessionAuthenticationFilter::class)
@EnableConfigurationProperties(com.chessprobe.config.SessionCookieProperties::class)
class AnalysisTriggerControllerTest {
    @Autowired
    lateinit var mockMvc: MockMvc

    @MockBean
    lateinit var analysisTriggerService: AnalysisTriggerService

    @MockBean
    lateinit var identitySessionService: IdentitySessionService

    private fun trigger(jobId: Any?) =
        mockMvc.post("/api/analysis/trigger") {
            contentType = MediaType.APPLICATION_JSON
            content = if (jobId == null) "{}" else """{"jobId":"$jobId"}"""
        }

    @Test
    fun `trigger claims the job, starts async analysis and returns 202`() {
        val job =
            AsyncJob(
                username = "u",
                platform = "CHESS_COM",
                status = "COMPLETED",
                analysisStatus = "ANALYZING",
                workerToken = UUID.randomUUID(),
            )
        whenever(analysisTriggerService.claim(eq(job.id), anyOrNull())).thenReturn(job)

        trigger(job.id).andExpect {
            status { isAccepted() }
            jsonPath("$.jobId") { value(job.id.toString()) }
            jsonPath("$.status") { value("COMPLETED") }
            jsonPath("$.analysisStatus") { value("ANALYZING") }
        }

        verify(analysisTriggerService).runAnalysis(job.id, job.workerToken!!)
    }

    @Test
    fun `trigger of a non-triggerable job is 409 and starts nothing`() {
        val jobId = UUID.randomUUID()
        whenever(analysisTriggerService.claim(eq(jobId), anyOrNull()))
            .thenThrow(AnalysisNotTriggerableException("Analysis is already running"))

        trigger(jobId).andExpect {
            status { isConflict() }
            jsonPath("$.error") { value("ANALYSIS_NOT_TRIGGERABLE") }
        }

        verify(analysisTriggerService, never()).runAnalysis(any(), any())
    }

    @Test
    fun `trigger of an unknown job is 404`() {
        val jobId = UUID.randomUUID()
        whenever(analysisTriggerService.claim(eq(jobId), anyOrNull())).thenThrow(NoSuchElementException("Job not found"))

        trigger(jobId).andExpect { status { isNotFound() } }
    }

    @Test
    fun `trigger of another user's job is 403`() {
        val jobId = UUID.randomUUID()
        whenever(analysisTriggerService.claim(eq(jobId), anyOrNull())).thenThrow(ForbiddenAccountException())

        trigger(jobId).andExpect { status { isForbidden() } }
    }

    @Test
    fun `trigger without jobId is 400`() {
        trigger(null).andExpect { status { isBadRequest() } }

        verify(analysisTriggerService, never()).claim(any(), anyOrNull())
    }
}
