package com.example.moacalendar.data

import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import com.example.moacalendar.model.CalendarEvent
import com.example.moacalendar.model.CalendarItem
import com.example.moacalendar.model.UserProfile
import com.example.moacalendar.ReminderNotifications
import com.example.moacalendar.widget.MoaCalendarWidgetProvider
import com.example.moacalendar.widget.MoaMonthWidgetProvider
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.UUID

class MoaRepository(private val context: Context) {

    private val apiClient = MoaApiClient(context)
    private val prefs: SharedPreferences =
        context.getSharedPreferences("moa_repo_prefs", Context.MODE_PRIVATE)

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    private val _calendars = MutableStateFlow<List<CalendarItem>>(emptyList())
    val calendars: StateFlow<List<CalendarItem>> = _calendars.asStateFlow()

    private val _activeCalendar = MutableStateFlow<CalendarItem?>(null)
    val activeCalendar: StateFlow<CalendarItem?> = _activeCalendar.asStateFlow()

    private val _events = MutableStateFlow<List<CalendarEvent>>(emptyList())
    val events: StateFlow<List<CalendarEvent>> = _events.asStateFlow()

    private val _currentUser = MutableStateFlow<UserProfile?>(null)
    val currentUser: StateFlow<UserProfile?> = _currentUser.asStateFlow()

    init {
        loadCachedData()
    }

    private fun loadCachedData() {
        val cachedCalJson = prefs.getString("cached_calendars", null)
        val cachedEventsJson = prefs.getString("cached_events", null)
        val activeCalId = prefs.getString("active_calendar_id", null)

        val calList: List<CalendarItem> = if (!cachedCalJson.isNullOrBlank()) {
            try {
                json.decodeFromString(cachedCalJson)
            } catch (e: Exception) {
                createDefaultCalendars()
            }
        } else {
            createDefaultCalendars()
        }

        val eventList: List<CalendarEvent> = if (!cachedEventsJson.isNullOrBlank()) {
            try {
                json.decodeFromString(cachedEventsJson)
            } catch (e: Exception) {
                createDefaultEvents(calList.firstOrNull()?.id ?: "cal-1")
            }
        } else {
            createDefaultEvents(calList.firstOrNull()?.id ?: "cal-1")
        }

        _calendars.value = calList
        val selected = calList.firstOrNull { it.id == activeCalId } ?: calList.firstOrNull()
        _activeCalendar.value = selected
        _events.value = eventList
    }

    private fun saveCachedData() {
        prefs.edit()
            .putString("cached_calendars", json.encodeToString(_calendars.value))
            .putString("cached_events", json.encodeToString(_events.value))
            .putString("active_calendar_id", _activeCalendar.value?.id)
            .apply()

        MoaCalendarWidgetProvider.notifyUpdate(context)
        MoaMonthWidgetProvider.notifyUpdate(context)
        ReminderNotifications.schedule(context, _events.value)
    }

    private fun createDefaultCalendars(): List<CalendarItem> {
        return listOf(
            CalendarItem(id = "default-cal-1", name = "우리의 공유 캘린더", color = "sage", role = "owner"),
            CalendarItem(id = "default-cal-2", name = "팀 프로젝트", color = "teal", role = "editor")
        )
    }

    private fun createDefaultEvents(calId: String): List<CalendarEvent> {
        val today = LocalDate.now().format(DateTimeFormatter.ISO_LOCAL_DATE)
        return listOf(
            CalendarEvent(
                id = UUID.randomUUID().toString(),
                calendar_id = calId,
                title = "함께하는 저녁",
                start = "${today}T19:00",
                end = "${today}T20:30",
                color = "sage",
                notes = "맛있는 식사와 이야기",
                category = "약속",
                all_day = false,
                is_todo = false,
                completed = false
            ),
            CalendarEvent(
                id = UUID.randomUUID().toString(),
                calendar_id = calId,
                title = "주말 나들이 계획",
                start = "${today}T10:00",
                end = "${today}T11:00",
                color = "peach",
                notes = "준비물 챙기기",
                category = "개인",
                all_day = false,
                is_todo = true,
                completed = false
            )
        )
    }

    suspend fun refreshAll(): Result<Unit> {
        val meRes = apiClient.getMe()
        if (meRes.isSuccess) {
            _currentUser.value = meRes.getOrNull()
        }

        val calRes = apiClient.getCalendars()
        if (calRes.isSuccess && !calRes.getOrNull().isNullOrEmpty()) {
            val list = calRes.getOrNull()!!
            _calendars.value = list
            val currentActiveId = _activeCalendar.value?.id
            val matched = list.firstOrNull { it.id == currentActiveId } ?: list.first()
            _activeCalendar.value = matched

            val allEvents = mutableListOf<CalendarEvent>()
            for (cal in list) {
                val evRes = apiClient.getEvents(cal.id)
                if (evRes.isSuccess) {
                    allEvents.addAll(evRes.getOrNull().orEmpty())
                }
            }
            _events.value = allEvents.distinctBy { it.id }
            saveCachedData()
            return Result.success(Unit)
        } else {
            saveCachedData()
            return Result.success(Unit)
        }
    }

    fun selectCalendar(calendar: CalendarItem) {
        _activeCalendar.value = calendar
        prefs.edit().putString("active_calendar_id", calendar.id).apply()
        saveCachedData()
    }

    suspend fun addCalendar(name: String, slug: String? = null): Result<CalendarItem> {
        val res = apiClient.createCalendar(name, slug)
        val created = if (res.isSuccess) {
            res.getOrNull()!!
        } else {
            CalendarItem(id = UUID.randomUUID().toString(), name = name, color = "sage", role = "owner")
        }
        val updated = _calendars.value + created
        _calendars.value = updated
        _activeCalendar.value = created
        saveCachedData()
        return Result.success(created)
    }

    suspend fun addEvent(event: CalendarEvent, repeatWeeks: Int = 1): Result<Unit> {
        val calId = _activeCalendar.value?.id ?: return Result.failure(Exception("활성 캘린더가 없습니다"))
        val evWithCal = event.copy(calendar_id = calId)
        
        val created = apiClient.createEvent(calId, evWithCal, repeatWeeks)
        val syncedEvents = if (created.isSuccess) apiClient.getEvents(calId).getOrNull() else null
        val updated = syncedEvents ?: (_events.value + evWithCal)
        _events.value = updated
        saveCachedData()
        return Result.success(Unit)
    }

    suspend fun updateEvent(event: CalendarEvent): Result<Unit> {
        val calId = _activeCalendar.value?.id ?: return Result.failure(Exception("활성 캘린더가 없습니다"))
        apiClient.updateEvent(calId, event)

        val updated = _events.value.map { if (it.id == event.id) event else it }
        _events.value = updated
        saveCachedData()
        return Result.success(Unit)
    }

    suspend fun deleteEvent(event: CalendarEvent): Result<Unit> {
        val calId = _activeCalendar.value?.id ?: return Result.failure(Exception("활성 캘린더가 없습니다"))
        apiClient.deleteEvent(calId, event.id, event.version)

        val updated = _events.value.filter { it.id != event.id }
        _events.value = updated
        saveCachedData()
        return Result.success(Unit)
    }

    fun updateFromWeb(eventsJson: String?, calendarsJson: String?) {
        var changed = false
        if (!eventsJson.isNullOrBlank()) {
            try {
                val list = json.decodeFromString<List<CalendarEvent>>(eventsJson)
                _events.value = list
                changed = true
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
        if (!calendarsJson.isNullOrBlank()) {
            try {
                val cList = json.decodeFromString<List<CalendarItem>>(calendarsJson)
                _calendars.value = cList
                val currentActiveId = _activeCalendar.value?.id
                _activeCalendar.value = cList.firstOrNull { it.id == currentActiveId } ?: cList.firstOrNull()
                changed = true
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
        if (changed) {
            saveCachedData()
        }
    }

    companion object {
        private var instance: MoaRepository? = null

        fun getInstance(context: Context): MoaRepository {
            return instance ?: synchronized(this) {
                instance ?: MoaRepository(context.applicationContext).also { instance = it }
            }
        }

        fun getTodayEventsForWidget(context: Context): Pair<String, List<CalendarEvent>> {
            val repo = getInstance(context)
            val todayStr = LocalDate.now().format(DateTimeFormatter.ISO_LOCAL_DATE)
            val calName = repo.activeCalendar.value?.name ?: "모아 캘린더"
            val allEvents = repo.events.value

            val todayEvents = allEvents.filter { event ->
                if (event.is_cancelled) return@filter false
                val startDate = event.start.substringBefore("T")
                val endDate = event.end.substringBefore("T")
                startDate <= todayStr && todayStr <= endDate
            }.sortedBy { it.start }

            return Pair(calName, todayEvents)
        }

        fun getUpcomingEventsForWidget(context: Context, maxDays: Long = 14): Pair<String, List<CalendarEvent>> {
            val repo = getInstance(context)
            val today = LocalDate.now()
            val todayStr = today.format(DateTimeFormatter.ISO_LOCAL_DATE)
            val maxDateStr = today.plusDays(maxDays).format(DateTimeFormatter.ISO_LOCAL_DATE)
            val calName = repo.activeCalendar.value?.name ?: "모아 캘린더"
            val allEvents = repo.events.value

            val upcomingEvents = allEvents.filter { event ->
                if (event.is_cancelled) return@filter false
                val startDate = event.start.substringBefore("T")
                val endDate = event.end.substringBefore("T")
                endDate >= todayStr && startDate <= maxDateStr
            }.sortedWith(compareBy({ it.start }, { it.end }))

            return Pair(calName, upcomingEvents)
        }

        fun notifyUpdate(context: Context) {
            try {
                val agendaIntent = Intent(context, MoaCalendarWidgetProvider::class.java).apply {
                    action = MoaCalendarWidgetProvider.ACTION_REFRESH_WIDGET
                }
                context.sendBroadcast(agendaIntent)

                val monthIntent = Intent(context, MoaMonthWidgetProvider::class.java).apply {
                    action = MoaMonthWidgetProvider.ACTION_REFRESH_MONTH_WIDGET
                }
                context.sendBroadcast(monthIntent)
            } catch (e: Exception) {
                e.printStackTrace()
            }
        }
    }
}
