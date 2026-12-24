package com.example.moacalendar.data

import android.content.Context
import android.content.SharedPreferences
import com.example.moacalendar.model.CalendarEvent
import com.example.moacalendar.model.CalendarItem
import com.example.moacalendar.model.MeResponse
import com.example.moacalendar.model.UserProfile
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

class MoaApiClient(private val context: Context) {

    // 항상 운영 서버에 고정
    val baseUrl: String = "https://dwm.brightnetworks.kr"

    private val prefs: SharedPreferences =
        context.getSharedPreferences("moa_api_prefs", Context.MODE_PRIVATE)

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    var sessionCookie: String?
        get() = prefs.getString("session_cookie", null)
        set(value) = prefs.edit().putString("session_cookie", value).apply()

    private fun openConnection(endpoint: String, method: String): HttpURLConnection {
        val url = URL("$baseUrl$endpoint")
        val conn = url.openConnection() as HttpURLConnection
        conn.requestMethod = method
        conn.connectTimeout = 10000
        conn.readTimeout = 10000
        conn.setRequestProperty("Accept", "application/json")
        conn.setRequestProperty("Origin", baseUrl)
        sessionCookie?.let {
            conn.setRequestProperty("Cookie", "session=$it")
        }
        return conn
    }

    private fun extractCookies(conn: HttpURLConnection) {
        val headerFields = conn.headerFields
        val cookies = headerFields["Set-Cookie"] ?: headerFields["set-cookie"]
        cookies?.forEach { cookieHeader ->
            val parts = cookieHeader.split(";").map { it.trim() }
            parts.forEach { part ->
                if (part.startsWith("session=")) {
                    val value = part.removePrefix("session=")
                    if (value.isNotBlank()) {
                        sessionCookie = value
                    }
                }
            }
        }
    }

    suspend fun getMe(): Result<UserProfile?> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/me", "GET")
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                val text = conn.inputStream.bufferedReader().use { it.readText() }
                val me = json.decodeFromString<MeResponse>(text)
                Result.success(me.user)
            } else {
                Result.success(null)
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun getCalendars(): Result<List<CalendarItem>> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars", "GET")
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                val text = conn.inputStream.bufferedReader().use { it.readText() }
                val list = json.decodeFromString<List<CalendarItem>>(text)
                Result.success(list)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun createCalendar(name: String, slug: String?): Result<CalendarItem> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars", "POST")
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

            val payload = buildJsonObject {
                put("name", name)
                if (!slug.isNullOrBlank()) {
                    put("slug", slug)
                }
            }.toString()

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                val text = conn.inputStream.bufferedReader().use { it.readText() }
                val item = json.decodeFromString<CalendarItem>(text)
                Result.success(item)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun getEvents(calendarId: String): Result<List<CalendarEvent>> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars/$calendarId/events", "GET")
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                val text = conn.inputStream.bufferedReader().use { it.readText() }
                val list = json.decodeFromString<List<CalendarEvent>>(text)
                Result.success(list)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun createEvent(calendarId: String, event: CalendarEvent, repeatWeeks: Int = 1): Result<Boolean> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars/$calendarId/events", "POST")
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

            val payload = buildJsonObject {
                put("title", event.title)
                put("start", event.start)
                put("end", event.end)
                put("color", event.color)
                put("notes", event.notes)
                put("category", event.category)
                put("all_day", event.all_day)
                put("is_todo", event.is_todo)
                put("completed", event.completed)
                put("reminder_enabled", event.reminder_enabled)
                put("reminder_minutes", event.reminder_minutes)
                put("repeat_weeks", repeatWeeks)
            }.toString()

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                Result.success(true)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun updateEvent(calendarId: String, event: CalendarEvent): Result<Boolean> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars/$calendarId/events/${event.id}", "PUT")
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

            val payload = buildJsonObject {
                put("title", event.title)
                put("start", event.start)
                put("end", event.end)
                put("color", event.color)
                put("notes", event.notes)
                put("category", event.category)
                put("all_day", event.all_day)
                put("is_todo", event.is_todo)
                put("completed", event.completed)
                put("reminder_enabled", event.reminder_enabled)
                put("reminder_minutes", event.reminder_minutes)
                put("version", event.version)
            }.toString()

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                Result.success(true)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    suspend fun deleteEvent(calendarId: String, eventId: String, version: Int): Result<Boolean> = withContext(Dispatchers.IO) {
        try {
            val conn = openConnection("/api/calendars/$calendarId/events/$eventId", "DELETE")
            conn.doOutput = true
            conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")

            val payload = buildJsonObject {
                put("version", version)
            }.toString()

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(payload) }
            val code = conn.responseCode
            extractCookies(conn)
            if (code in 200..299) {
                Result.success(true)
            } else {
                val err = conn.errorStream?.bufferedReader()?.use { it.readText() } ?: "Error $code"
                Result.failure(Exception(err))
            }
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
}
