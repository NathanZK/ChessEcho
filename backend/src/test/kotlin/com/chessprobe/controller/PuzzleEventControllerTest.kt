package com.chessprobe.controller

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.dto.PuzzleEventRequest
import com.chessprobe.service.PuzzleSubmissionService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.kotlin.mock
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.util.UUID

class PuzzleEventControllerTest {
    private val submissionService: PuzzleSubmissionService = mock()
    private val controller = PuzzleEventController(submissionService)
    private val principal = AuthenticatedPrincipal(AppUser().id, devPrincipal = false)
    private val request =
        PuzzleEventRequest(
            positionId = UUID.randomUUID(),
            playerColor = "WHITE",
            eventType = SchedulingEventType.SOLVED,
            accountId = UUID.randomUUID(),
        )

    @Test
    fun `record delegates scheduling events to the service and accepts recorded events`() {
        whenever(submissionService.recordSchedulingEvent(request, principal)).thenReturn(true)

        val response = controller.record(request, principal)

        assertEquals(202, response.statusCode.value())
        verify(submissionService).recordSchedulingEvent(request, principal)
    }
}
