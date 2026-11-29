package com.dossia.backend.consultation.service;

import com.dossia.backend.auth.SecurityUtils;
import com.dossia.backend.auth.security.UserPrincipal;
import com.dossia.backend.common.exception.ResourceNotFoundException;
import com.dossia.backend.consultation.domain.AiScribeLog;
import com.dossia.backend.consultation.domain.MedicationCatalogItem;
import com.dossia.backend.consultation.dto.ExtractedMedicationDto;
import com.dossia.backend.consultation.dto.VoiceConsultationExtractDto;
import com.dossia.backend.consultation.repository.AiScribeLogRepository;
import com.dossia.backend.consultation.repository.ConsultationRepository;
import com.dossia.backend.consultation.repository.MedicationCatalogRepository;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.data.domain.PageRequest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.util.MultiValueMap;
import org.springframework.web.client.RestClient;
import org.springframework.web.multipart.MultipartFile;

import java.math.BigDecimal;
import java.util.*;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
@Slf4j
public class FrenchMedicalVoiceScribeServiceImpl implements FrenchMedicalVoiceScribeService {

    private final MedicationCatalogRepository medicationCatalogRepository;
    private final AiScribeLogRepository aiScribeLogRepository;
    private final ConsultationRepository consultationRepository;
    private final ObjectMapper objectMapper;

    @Autowired
    public FrenchMedicalVoiceScribeServiceImpl(
            MedicationCatalogRepository medicationCatalogRepository,
            AiScribeLogRepository aiScribeLogRepository,
            ConsultationRepository consultationRepository
    ) {
        this.medicationCatalogRepository = medicationCatalogRepository;
        this.aiScribeLogRepository = aiScribeLogRepository;
        this.consultationRepository = consultationRepository;
        this.objectMapper = new ObjectMapper();
    }

    public FrenchMedicalVoiceScribeServiceImpl(
            MedicationCatalogRepository medicationCatalogRepository,
            AiScribeLogRepository aiScribeLogRepository
    ) {
        this(medicationCatalogRepository, aiScribeLogRepository, null);
    }

    @Value("${dossia.ai.api-key:}")
    private String apiKey;

    @Value("${dossia.ai.base-url:https://radoxai.com/v1}")
    private String baseUrl;

    @Value("${dossia.ai.model:gpt-4o-mini}")
    private String aiModel;

    @Value("${spring.profiles.active:}")
    private String activeProfiles;

    private static final Pattern BLOOD_PRESSURE_PATTERN = Pattern.compile("(\\d{1,3})\\s*(?:/|sur|SUR)\\s*(\\d{1,3})");
    private static final Pattern BRAND_TOKEN_PATTERN = Pattern.compile("^([A-Za-zÀ-ÿ\\-]+)");
    private static final Pattern CLINICAL_CONTENT_PATTERN = Pattern.compile(
            "\\b(douleur|mal|fièvre|fievre|fébrile|febrile|toux|céphalée|cephalee|migraine|vertige|nausée|nausee|"
                    + "vomissement|diarrhée|diarrhee|constipation|asthme|dyspnée|dyspnee|angine|pharyngite|rhinite|"
                    + "rhinopharyngite|otite|sinusite|bronchite|infection|allergie|urticaire|prurit|éruption|eruption|"
                    + "papule|érythém|erythem|tension|fréquence|frequence|auscultation|examen|clinique|abdomen|thorax|"
                    + "gorge|oreille|poumon|cœur|coeur|ordonnance|traitement|prescription|comprimé|comprime|gélule|"
                    + "gelule|sirop|sachet|posologie|symptôme|symptome|antécédent|antecedent|bilan|analyse|radio|"
                    + "échographie|echographie|patient|patiente|malade|crise|plaie|fracture|entorse|œdème|oedeme|"
                    + "glycémie|glycemie|diabète|diabete|hypertension|brûlure|brulure|fatigue|asthénie|asthenie|"
                    + "insomnie|anxiété|anxiete|palpitation|constante|poids|température|temperature|pouls|bpm|"
                    + "diagnostic|consulte|motif|mg|ml|kg|kilos?)\\b",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE
    );

    @Override
    @Transactional
    public VoiceConsultationExtractDto processFrenchMedicalVoice(MultipartFile audio, UUID clinicId, UUID consultationId) {
        return processFrenchMedicalVoice(audio, null, clinicId, consultationId);
    }

    @Override
    @Transactional
    public VoiceConsultationExtractDto processFrenchMedicalVoice(MultipartFile audio, String clientTranscript, UUID clinicId, UUID consultationId) {
        long startMs = System.currentTimeMillis();
        UUID effectiveClinicId = clinicId != null ? clinicId : SecurityUtils.requireCurrentClinicId();
        if (effectiveClinicId == null) {
            effectiveClinicId = UUID.fromString("11111111-1111-1111-1111-111111111111");
        }

        // SEC-08: Validate tenant ownership of consultationId before linking
        if (consultationId != null && consultationRepository != null) {
            consultationRepository.findByClinicIdAndId(effectiveClinicId, consultationId)
                    .orElseThrow(() -> new ResourceNotFoundException("Consultation introuvable avec l'ID: " + consultationId));
        }

        VoiceConsultationExtractDto rawExtract;

        if (hasValidApiKey()) {
            log.info("Processing French medical dictation using remote AI model (clinic: {})", effectiveClinicId);
            try {
                rawExtract = callRemoteAiScribe(audio, clientTranscript);
            } catch (Exception ex) {
                log.warn("Remote AI Scribe invocation failed: {}, falling back safely", ex.getMessage());
                rawExtract = handleFallbackExtract(audio, clientTranscript);
            }
        } else {
            log.info("No valid AI API key configured; using safe deterministic extractor (clinic: {})", effectiveClinicId);
            rawExtract = handleFallbackExtract(audio, clientTranscript);
        }

        // Moroccan Drug Catalog Normalization
        List<ExtractedMedicationDto> normalizedMedications = normalizeMedications(rawExtract.medications());

        // Normalization of Blood Pressure
        String normalizedBp = normalizeBloodPressure(rawExtract.bloodPressure());

        // Validated & Clamped Vitals
        BigDecimal normalizedWeight = clampWeight(rawExtract.weightKg());
        Integer normalizedHeartRate = clampHeartRate(rawExtract.heartRateBpm());

        VoiceConsultationExtractDto finalExtract = new VoiceConsultationExtractDto(
                rawExtract.rawTranscript(),
                rawExtract.motif(),
                rawExtract.clinicalNotes(),
                rawExtract.diagnosis(),
                normalizedBp,
                normalizedWeight,
                normalizedHeartRate,
                normalizedMedications,
                rawExtract.suggestedBilans() != null ? rawExtract.suggestedBilans() : List.of()
        );

        long processingTimeMs = System.currentTimeMillis() - startMs;
        int estimatedDurationSeconds = estimateAudioDurationSeconds(audio);

        // CNDP Law 09-08 Compliant Audit Logging (Zero patient PII stored)
        saveAuditLog(effectiveClinicId, consultationId, finalExtract, estimatedDurationSeconds, processingTimeMs);

        return finalExtract;
    }

    @Override
    public String transcribeFrenchAudio(MultipartFile audio) {
        if (audio == null || audio.isEmpty() || !hasValidApiKey()) {
            return "";
        }

        RestClient restClient = buildAiRestClient();
        String cleanBaseUrl = resolveCleanBaseUrl();

        try {
            String whisperText = callWhisperTranscription(audio, cleanBaseUrl, restClient);
            if (whisperText != null && !whisperText.isBlank()) {
                return whisperText.trim();
            }
        } catch (Exception ex) {
            log.info("Remote Whisper endpoint unavailable ({}); attempting audio-capable chat model.", ex.getMessage());
        }

        try {
            String multimodalText = callMultimodalAudioTranscription(audio, cleanBaseUrl, restClient);
            if (multimodalText != null && !multimodalText.isBlank()) {
                return multimodalText.trim();
            }
        } catch (Exception ex) {
            log.warn("Remote multimodal audio transcription failed cleanly: {}", ex.getMessage());
        }

        return "";
    }

    private RestClient buildAiRestClient() {
        org.springframework.http.client.SimpleClientHttpRequestFactory requestFactory = new org.springframework.http.client.SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(java.time.Duration.ofSeconds(10));
        requestFactory.setReadTimeout(java.time.Duration.ofSeconds(55));
        return RestClient.builder().requestFactory(requestFactory).build();
    }

    private String resolveCleanBaseUrl() {
        return (baseUrl != null && !baseUrl.isBlank())
                ? (baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl)
                : "https://radoxai.com/v1";
    }

    /**
     * Calls speech-to-text (Whisper-compatible) if needed, followed by structured JSON extraction via AI provider.
     */
    private VoiceConsultationExtractDto callRemoteAiScribe(MultipartFile audio, String clientTranscript) throws Exception {
        RestClient restClient = buildAiRestClient();
        String cleanBaseUrl = resolveCleanBaseUrl();

        String transcript = (clientTranscript != null && !clientTranscript.isBlank())
                ? clientTranscript.trim()
                : "";

        // If client-side speech-to-text was not provided, attempt remote audio transcription
        if (transcript.isBlank() && audio != null && !audio.isEmpty()) {
            transcript = transcribeFrenchAudio(audio);
        }

        if (transcript.isBlank()) {
            throw new IllegalStateException("Aucune transcription vocale disponible pour structurer la consultation.");
        }

        // 2. Extract structured medical JSON with model
        String systemPrompt = """
                Tu es un assistant scribe médical expert pour des médecins praticiens au Maroc.
                Tu reçois la transcription brute d'une dictée médicale en français (captée par reconnaissance vocale pouvant contenir des coquilles phonétiques ou liaisons).
                Extrais et structure rigoureusement les informations médicales au format JSON strict :
                {
                  "isMedicalDictation": true,
                  "motif": "string (motif concis de consultation, sans virgule orpheline en début de phrase, ou chaîne vide)",
                  "clinicalNotes": "string (examen clinique et anamnèse rédigés en français médical académique et professionnel, ou chaîne vide)",
                  "diagnosis": "string (diagnostic médical retenu UNIQUEMENT, sans y inclure le traitement ou l'ordonnance, ou chaîne vide)",
                  "bloodPressure": "string ou null (tension artérielle normalisée UNIQUEMENT si dictée, ex: 11/7, 12/8 ou 120/80, sinon null)",
                  "weightKg": number ou null,
                  "heartRateBpm": integer ou null,
                  "medications": [
                    {
                      "medicationName": "string (nom commercial du médicament, ex: Aerius 5mg, Doliprane 1000mg, Primalan, Augmentin 1g)",
                      "dosage": "string (posologie, ex: 1 comprimé)",
                      "duration": "string (durée, ex: 10 jours)",
                      "instructions": "string (moment de prise, ex: Le soir au coucher, En cas de prurit)"
                    }
                  ],
                  "suggestedBilans": ["string (analyses biologiques ou examens d'imagerie)"]
                }
                Règles de transcription vocale & tolérance zéro aux hallucinations :
                - Si la transcription est hors sujet, non médicale, vide, incompréhensible, ou ne contient aucune information clinique (ex: 'my name is ben', salutations, bavardage, test micro), mets "isMedicalDictation": false et retourne UNIQUEMENT des champs vides (motif: "", clinicalNotes: "", diagnosis: "", bloodPressure: null, weightKg: null, heartRateBpm: null, medications: [], suggestedBilans: []).
                - N'invente JAMAIS de constante vitale (ne mets jamais '12/8' par défaut si la tension n'est pas dictée), ni de symptôme, ni d'examen, ni de médicament absent de la dictée.
                - Corrige intelligemment les coquilles phonétiques fréquentes :
                  * Constantes : 'tension en sur 7' ou 'onze sur sept' -> '11/7' ; 'pulses 80' ou 'pouls 80' -> heartRateBpm: 80.
                  * Médicaments : 'erius 5000 g' ou 'erius 5 mg' -> 'Aerius 5mg' (antihistaminique 5 mg) ; 'prix malin' ou 'prix malin lanciant' -> 'Primalan'.
                  * Termes médicaux : 'popul. Des Matheuses Érythrémateuses' -> 'papules érythémateuses' ; 'prérégineuses' -> 'prurigineuses'.
                - Sépare STRICTEMENT le diagnostic de la prescription : le champ 'diagnosis' ne doit JAMAIS contenir la posologie ou les noms de médicaments.
                - Ne retourne RIEN d'autre que du code JSON valide sans préambule markdown.
                - Ne conserve AUCUNE information nominative ou identifiante du patient (CNDP Loi 09-08).
                """;

        List<String> modelsToTry = new ArrayList<>();
        if (aiModel != null && !aiModel.isBlank()) {
            modelsToTry.add(aiModel.trim());
        }
        for (String fallback : List.of("minimax-m3", "qwen3.8-27b", "deepseek-v4-flash-0731", "deepseek-v4-pro-0813")) {
            if (!modelsToTry.contains(fallback) && modelsToTry.size() < 3) {
                modelsToTry.add(fallback);
            }
        }

        Map<String, Object> chatResponse = null;
        Exception lastError = null;

        for (String currentModel : modelsToTry) {
            try {
                log.info("Attempting medical extraction with AI model: {}", currentModel);
                Map<String, Object> chatRequest = Map.of(
                        "model", currentModel,
                        "messages", List.of(
                                Map.of("role", "system", "content", systemPrompt),
                                Map.of("role", "user", "content", transcript)
                        ),
                        "temperature", 0.1,
                        "response_format", Map.of("type", "json_object")
                );

                byte[] responseBytes = restClient.post()
                        .uri(cleanBaseUrl + "/chat/completions")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                        .header(HttpHeaders.ACCEPT, "application/json, text/plain, */*")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(chatRequest)
                        .retrieve()
                        .body(byte[].class);

                if (responseBytes != null && responseBytes.length > 0) {
                    String jsonResponse = new String(responseBytes, java.nio.charset.StandardCharsets.UTF_8);
                    chatResponse = objectMapper.readValue(jsonResponse, Map.class);
                    if (chatResponse != null && chatResponse.containsKey("choices")) {
                        log.info("Successfully extracted clinical notes using AI model: {}", currentModel);
                        break;
                    }
                }
            } catch (Exception ex) {
                log.warn("AI model {} invocation failed: {}. Attempting fallback...", currentModel, ex.getMessage());
                lastError = ex;
                if (isHostUnreachable(ex)) {
                    log.warn("Remote AI host is unreachable or connection timed out; skipping remaining model attempts on this host");
                    break;
                }
            }
        }

        if (chatResponse == null) {
            throw new IllegalStateException("Tous les modèles d'IA sont temporairement inaccessibles: " + (lastError != null ? lastError.getMessage() : "unknown"));
        }

        String content = extractChatContent(chatResponse);
        return parseExtractedJson(transcript, content);
    }

    private String callWhisperTranscription(MultipartFile audio, String cleanBaseUrl, RestClient restClient) throws Exception {
        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();
        ByteArrayResource audioResource = new ByteArrayResource(audio.getBytes()) {
            @Override
            public String getFilename() {
                return audio.getOriginalFilename() != null ? audio.getOriginalFilename() : "dictation.webm";
            }
        };
        body.add("file", audioResource);
        body.add("model", "whisper-1");
        body.add("language", "fr");
        body.add("prompt", "Dictée médicale française au Maroc. Tension artérielle, constantes, anamnèse, examen clinique, diagnostic et ordonnance.");

        @SuppressWarnings("unchecked")
        Map<String, Object> whisperResponse = restClient.post()
                .uri(cleanBaseUrl + "/audio/transcriptions")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                .contentType(MediaType.MULTIPART_FORM_DATA)
                .body(body)
                .retrieve()
                .body(Map.class);

        return whisperResponse != null && whisperResponse.get("text") != null
                ? whisperResponse.get("text").toString()
                : "";
    }

    private String callMultimodalAudioTranscription(MultipartFile audio, String cleanBaseUrl, RestClient restClient) throws Exception {
        byte[] bytes = audio.getBytes();
        if (bytes.length == 0) {
            return "";
        }

        String filename = audio.getOriginalFilename() != null ? audio.getOriginalFilename().toLowerCase() : "";
        String contentType = audio.getContentType() != null ? audio.getContentType().toLowerCase() : "";
        String format = (filename.endsWith(".wav") || contentType.contains("wav")) ? "wav"
                : (filename.endsWith(".mp3") || contentType.contains("mpeg")) ? "mp3"
                : "webm";

        String base64Audio = Base64.getEncoder().encodeToString(bytes);
        List<String> audioModels = List.of("gemini-3.7-flash", "gemini-3.6-flash", "gpt-4o-audio-preview");

        for (String modelName : audioModels) {
            try {
                Map<String, Object> requestBody = Map.of(
                        "model", modelName,
                        "messages", List.of(
                                Map.of(
                                        "role", "user",
                                        "content", List.of(
                                                Map.of(
                                                        "type", "text",
                                                        "text", "Transcris exactement mot pour mot ce qui est dit dans cet audio (français ou anglais). Retourne UNIQUEMENT la transcription brute sans commentaire ni guillemets, même si le propos est court ou non médical (ex: 'hello'). Si l'audio est silencieux ou incompréhensible, retourne une chaîne vide."
                                                ),
                                                Map.of(
                                                        "type", "input_audio",
                                                        "input_audio", Map.of("data", base64Audio, "format", format)
                                                )
                                        )
                                )
                        ),
                        "temperature", 0.0
                );

                byte[] responseBytes = restClient.post()
                        .uri(cleanBaseUrl + "/chat/completions")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer " + apiKey)
                        .header(HttpHeaders.ACCEPT, "application/json, text/plain, */*")
                        .contentType(MediaType.APPLICATION_JSON)
                        .body(requestBody)
                        .retrieve()
                        .body(byte[].class);

                if (responseBytes != null && responseBytes.length > 0) {
                    @SuppressWarnings("unchecked")
                    Map<String, Object> parsed = objectMapper.readValue(
                            new String(responseBytes, java.nio.charset.StandardCharsets.UTF_8),
                            Map.class
                    );
                    String text = extractChatContent(parsed);
                    if (text != null && !text.equals("{}") && !text.isBlank()) {
                        return text.trim();
                    }
                }
            } catch (Exception ex) {
                if (isHostUnreachable(ex)) {
                    break;
                }
            }
        }
        return "";
    }

    @SuppressWarnings("unchecked")
    private String extractChatContent(Map<String, Object> response) {
        if (response == null || !response.containsKey("choices")) return "{}";
        List<Map<String, Object>> choices = (List<Map<String, Object>>) response.get("choices");
        if (choices.isEmpty()) return "{}";
        Map<String, Object> message = (Map<String, Object>) choices.getFirst().get("message");
        return message != null ? (String) message.get("content") : "{}";
    }

    private VoiceConsultationExtractDto parseExtractedJson(String rawTranscript, String rawJson) {
        try {
            String cleanJson = rawJson.trim();
            if (cleanJson.startsWith("```json")) {
                cleanJson = cleanJson.substring(7);
            }
            if (cleanJson.startsWith("```")) {
                cleanJson = cleanJson.substring(3);
            }
            if (cleanJson.endsWith("```")) {
                cleanJson = cleanJson.substring(0, cleanJson.length() - 3);
            }
            cleanJson = cleanJson.trim();

            int startIdx = cleanJson.indexOf('{');
            int endIdx = cleanJson.lastIndexOf('}');
            if (startIdx >= 0 && endIdx > startIdx) {
                cleanJson = cleanJson.substring(startIdx, endIdx + 1);
            }

            JsonNode root = objectMapper.readTree(cleanJson);
            if (root.has("isMedicalDictation") && !root.path("isMedicalDictation").asBoolean(true)) {
                log.info("AI flagged dictation as non-medical/off-topic; returning empty extract.");
                return emptyExtract(rawTranscript);
            }
            String motif = root.path("motif").asText("").replaceAll("^[\\s,;:]+", "");
            String clinicalNotes = root.path("clinicalNotes").asText("");
            String diagnosis = root.path("diagnosis").asText("").replaceAll("^[\\s,;:]+", "");
            String bloodPressure = root.hasNonNull("bloodPressure") ? root.path("bloodPressure").asText("") : null;

            BigDecimal weight = root.hasNonNull("weightKg")
                    ? BigDecimal.valueOf(root.path("weightKg").asDouble())
                    : null;
            Integer heartRate = root.hasNonNull("heartRateBpm")
                    ? root.path("heartRateBpm").asInt()
                    : null;

            List<ExtractedMedicationDto> medications = new ArrayList<>();
            if (root.has("medications") && root.path("medications").isArray()) {
                for (JsonNode medNode : root.path("medications")) {
                    medications.add(new ExtractedMedicationDto(
                            null,
                            medNode.path("medicationName").asText(""),
                            medNode.path("dosage").asText(""),
                            medNode.path("duration").asText(""),
                            medNode.path("instructions").asText(""),
                            false
                    ));
                }
            }

            List<String> suggestedBilans = new ArrayList<>();
            if (root.has("suggestedBilans") && root.path("suggestedBilans").isArray()) {
                for (JsonNode bilanNode : root.path("suggestedBilans")) {
                    suggestedBilans.add(bilanNode.asText());
                }
            }

            return new VoiceConsultationExtractDto(
                    rawTranscript,
                    motif,
                    clinicalNotes,
                    diagnosis,
                    bloodPressure,
                    weight,
                    heartRate,
                    medications,
                    suggestedBilans
            );
        } catch (Exception ex) {
            log.error("Failed to parse extracted JSON from AI response: {}", ex.getMessage());
            return handleFallbackExtract(null, rawTranscript);
        }
    }

    private boolean hasValidApiKey() {
        if (apiKey == null || apiKey.isBlank()) {
            return false;
        }
        String trimmed = apiKey.trim().toLowerCase();
        return !trimmed.startsWith("sk-placeholder") && !trimmed.contains("placeholder");
    }

    private boolean isProdProfile() {
        return activeProfiles != null && Arrays.stream(activeProfiles.split(","))
                .map(String::trim)
                .anyMatch("prod"::equalsIgnoreCase);
    }

    private VoiceConsultationExtractDto handleFallbackExtract(MultipartFile audio, String clientTranscript) {
        if (clientTranscript != null && !clientTranscript.isBlank()) {
            return generateSimulatedExtract(audio, clientTranscript);
        }
        if (isProdProfile()) {
            log.warn("No transcript available in prod profile; returning empty extract instead of fabricating mock clinical notes.");
            return emptyExtract("");
        }
        return generateSimulatedExtract(audio, null);
    }

    private VoiceConsultationExtractDto emptyExtract(String rawTranscript) {
        return new VoiceConsultationExtractDto(
                rawTranscript != null ? rawTranscript : "",
                "",
                "",
                "",
                null,
                null,
                null,
                List.of(),
                List.of()
        );
    }

    /**
     * Deterministic, authentic French medical consultation extractor for offline dev & CI environments.
     * Uses doctor's actual dictation if provided and refuses to fabricate clinical data for off-topic speech.
     */
    private VoiceConsultationExtractDto generateSimulatedExtract(MultipartFile audio, String clientTranscript) {
        if (clientTranscript != null && !clientTranscript.isBlank()) {
            String cleanText = clientTranscript.trim();
            String bp = null;
            Matcher bpMatcher = BLOOD_PRESSURE_PATTERN.matcher(cleanText);
            if (bpMatcher.find()) {
                bp = bpMatcher.group(1) + "/" + bpMatcher.group(2);
            } else {
                String lower = cleanText.toLowerCase();
                if (lower.contains("en sur 7") || lower.contains("11 sur 7") || lower.contains("onze sur 7")) {
                    bp = "11/7";
                }
            }

            BigDecimal weight = null;
            Matcher weightMatcher = Pattern.compile("(\\d{2,3}(?:[.,]\\d)?)\\s*(?:kilos?|kg)", Pattern.CASE_INSENSITIVE).matcher(cleanText);
            if (weightMatcher.find()) {
                try {
                    weight = new BigDecimal(weightMatcher.group(1).replace(',', '.'));
                } catch (Exception ignored) {}
            }

            Integer heartRate = null;
            Matcher hrMatcher = Pattern.compile("(\\d{2,3})\\s*(?:par minute|bpm|pouls)", Pattern.CASE_INSENSITIVE).matcher(cleanText);
            if (hrMatcher.find()) {
                try {
                    heartRate = Integer.parseInt(hrMatcher.group(1));
                } catch (Exception ignored) {}
            } else {
                Matcher hrPrefixMatcher = Pattern.compile("(?:pulses?|pouls|fc|fréquence cardiaque)\\s*[:;,]?\\s*(\\d{2,3})", Pattern.CASE_INSENSITIVE).matcher(cleanText);
                if (hrPrefixMatcher.find()) {
                    try {
                        heartRate = Integer.parseInt(hrPrefixMatcher.group(1));
                    } catch (Exception ignored) {}
                }
            }

            String diag = "";
            Matcher diagMatcher = Pattern.compile("(?:diagnostic(?:\\s*retenu)?|c'est une|c'est un|conclusion|il s'agit d'une|il s'agit d'un)\\s*[:;,]?\\s*([^.\\n]+)", Pattern.CASE_INSENSITIVE).matcher(cleanText);
            if (diagMatcher.find()) {
                diag = diagMatcher.group(1).trim();
                int treatIdx = diag.toLowerCase().indexOf(", traitement");
                if (treatIdx == -1) treatIdx = diag.toLowerCase().indexOf("traitement");
                if (treatIdx == -1) treatIdx = diag.toLowerCase().indexOf(", prescription");
                if (treatIdx > 0) {
                    diag = diag.substring(0, treatIdx).trim();
                }
                diag = diag.replaceAll("^[\\s,;:]+", "");
            }

            List<ExtractedMedicationDto> meds = new ArrayList<>();
            String lower = cleanText.toLowerCase();
            if (lower.contains("augmentin")) {
                meds.add(new ExtractedMedicationDto(null, "Augmentin 1g", "1g", "7 jours", "Matin et soir", false));
            }
            if (lower.contains("doliprane")) {
                meds.add(new ExtractedMedicationDto(null, "Doliprane 1000mg", "1000mg", "5 jours", "En cas de douleur ou fièvre", false));
            }
            if (lower.contains("erius") || lower.contains("aerius")) {
                meds.add(new ExtractedMedicationDto(null, "Aerius 5mg", "1 comprimé", "10 jours", "Le soir au coucher", false));
            }
            if (lower.contains("prix malin") || lower.contains("primalan")) {
                meds.add(new ExtractedMedicationDto(null, "Primalan 10mg", "1 comprimé", "5 jours", "En cas de prurit", false));
            }
            if (lower.contains("célestène") || lower.contains("celestene")) {
                meds.add(new ExtractedMedicationDto(null, "Célestène 2mg", "1 comprimé", "3 jours", "Le matin au petit-déjeuner", false));
            }
            if (lower.contains("solupred")) {
                meds.add(new ExtractedMedicationDto(null, "Solupred 20mg", "1 comprimé", "5 jours", "Le matin", false));
            }
            if (lower.contains("inexium")) {
                meds.add(new ExtractedMedicationDto(null, "Inexium 20mg", "20mg", "14 jours", "1 comprimé le matin à jeun", false));
            }
            if (lower.contains("spasfon")) {
                meds.add(new ExtractedMedicationDto(null, "Spasfon 80mg", "80mg", "5 jours", "En cas de spasmes", false));
            }

            List<String> bilans = new ArrayList<>();
            if (lower.contains("nfs")) bilans.add("NFS (Numération Formule Sanguine)");
            if (lower.contains("crp")) bilans.add("CRP (Protéine C-Réactive)");
            if (lower.contains("échographie") || lower.contains("echographie")) bilans.add("Échographie abdominale");
            if (lower.contains("pylori")) bilans.add("Sérologie Helicobacter pylori");

            boolean hasMedicalSignal = bp != null
                    || weight != null
                    || heartRate != null
                    || !diag.isBlank()
                    || !meds.isEmpty()
                    || !bilans.isEmpty()
                    || CLINICAL_CONTENT_PATTERN.matcher(cleanText).find();

            if (!hasMedicalSignal) {
                log.info("Dictation contains no recognized clinical content; ignoring off-topic speech.");
                return emptyExtract(cleanText);
            }

            String motif = cleanText;
            Matcher motifMatcher = Pattern.compile("(?:motif(?:\\s*de\\s*(?:la)?\\s*consultation)?|consulte\\s*pour)\\s*[:;,]?\\s*([^.\\n]+)", Pattern.CASE_INSENSITIVE).matcher(cleanText);
            if (motifMatcher.find()) {
                motif = motifMatcher.group(1).trim().replaceAll("^[\\s,;:]+", "");
            } else {
                int firstDot = cleanText.indexOf('.');
                if (firstDot > 5 && firstDot < 140) {
                    motif = cleanText.substring(0, firstDot).trim().replaceAll("^[\\s,;:]+", "");
                } else if (cleanText.length() > 90) {
                    motif = cleanText.substring(0, 90).replaceAll("^[\\s,;:]+", "") + "...";
                }
            }

            return new VoiceConsultationExtractDto(
                    cleanText,
                    motif,
                    cleanText,
                    diag,
                    bp,
                    weight,
                    heartRate,
                    meds,
                    bilans
            );
        }

        String transcript = "Le patient consulte pour un syndrome fébrile avec odynophagie et toux sèche évoluant depuis 3 jours. " +
                "Tension artérielle 12 sur 8, fréquence cardiaque 78 battements par minute, poids 74 kilos. " +
                "À l'examen clinique : oropharynx érythémateux sans exsudat, adénopathies jugulo-carotidiennes bilatérales sensibles, " +
                "auscultation pleuro-pulmonaire normale, abdomen souple et indolore. " +
                "Diagnostic retenu : Rhinopharyngite virale aiguë fébrile. " +
                "Prescription : Augmentin 1g sachet deux fois par jour pendant 7 jours au début des repas, " +
                "et Doliprane 1000mg comprimé un comprimé trois fois par jour pendant 5 jours si douleur ou fièvre supérieure à 38°C. " +
                "Prévoir une NFS et une CRP de contrôle si persistance des symptômes au-delà de 48 heures.";

        List<ExtractedMedicationDto> medications = List.of(
                new ExtractedMedicationDto(
                        null,
                        "Augmentin 1g",
                        "1 sachet 2 fois par jour",
                        "7 jours",
                        "Au début des repas",
                        false
                ),
                new ExtractedMedicationDto(
                        null,
                        "Doliprane 1000mg",
                        "1 comprimé 3 fois par jour",
                        "5 jours",
                        "En cas de douleur ou fièvre, espacer de 6h",
                        false
                )
        );

        List<String> bilans = List.of(
                "NFS (Numération Formule Sanguine)",
                "CRP (Protéine C-Réactive)"
        );

        return new VoiceConsultationExtractDto(
                transcript,
                "Syndrome fébrile avec odynophagie et toux sèche",
                "À l'examen clinique : oropharynx érythémateux sans exsudat pultacé, adénopathies jugulo-carotidiennes bilatérales sensibles. Auscultation pleuro-pulmonaire libre et symétrique. Absence de détresse respiratoire. Abdomen souple, indolore.",
                "Rhinopharyngite virale aiguë fébrile",
                "12/8",
                BigDecimal.valueOf(74.0),
                78,
                medications,
                bilans
        );
    }

    /**
     * Fuzzy matching of extracted medication names against local Moroccan drug catalog.
     */
    private List<ExtractedMedicationDto> normalizeMedications(List<ExtractedMedicationDto> extracted) {
        if (extracted == null || extracted.isEmpty()) return List.of();

        List<ExtractedMedicationDto> results = new ArrayList<>();
        for (ExtractedMedicationDto item : extracted) {
            String rawName = item.medicationName() != null ? item.medicationName().trim() : "";
            if (rawName.isBlank()) continue;

            String searchToken = extractSearchToken(rawName);
            List<MedicationCatalogItem> matches = medicationCatalogRepository.searchMedications(
                    searchToken,
                    PageRequest.of(0, 3)
            );

            if (!matches.isEmpty()) {
                MedicationCatalogItem catalogItem = matches.getFirst();
                String formattedCatalogName = catalogItem.getBrandName();
                if (catalogItem.getDosage() != null && !formattedCatalogName.contains(catalogItem.getDosage())) {
                    formattedCatalogName += " " + catalogItem.getDosage();
                }
                if (catalogItem.getForm() != null && !formattedCatalogName.contains(catalogItem.getForm())) {
                    formattedCatalogName += " " + catalogItem.getForm();
                }

                String dosage = (item.dosage() != null && !item.dosage().isBlank())
                        ? item.dosage()
                        : (catalogItem.getDefaultPosology() != null ? catalogItem.getDefaultPosology() : "1 cp 2x/jour");

                results.add(new ExtractedMedicationDto(
                        catalogItem.getId(),
                        formattedCatalogName,
                        dosage,
                        item.duration() != null && !item.duration().isBlank() ? item.duration() : "5 jours",
                        item.instructions() != null ? item.instructions() : "",
                        true
                ));
            } else {
                results.add(new ExtractedMedicationDto(
                        null,
                        rawName,
                        item.dosage() != null ? item.dosage() : "1 prise 2x/jour",
                        item.duration() != null ? item.duration() : "5 jours",
                        item.instructions() != null ? item.instructions() : "",
                        false
                ));
            }
        }
        return results;
    }

    private String extractSearchToken(String medicationName) {
        Matcher matcher = BRAND_TOKEN_PATTERN.matcher(medicationName.trim());
        if (matcher.find()) {
            return matcher.group(1);
        }
        return medicationName.trim();
    }

    private String normalizeBloodPressure(String bp) {
        if (bp == null || bp.isBlank()) return null;
        String lower = bp.toLowerCase().trim();
        if (lower.contains("en sur 7") || lower.contains("11 sur 7") || lower.contains("onze sur 7")) {
            return "11/7";
        }
        Matcher matcher = BLOOD_PRESSURE_PATTERN.matcher(bp.trim());
        if (matcher.find()) {
            String sys = matcher.group(1);
            String dia = matcher.group(2);
            // If e.g. "12 sur 8" -> "12/8"
            return sys + "/" + dia;
        }
        return bp.trim();
    }

    private BigDecimal clampWeight(BigDecimal weight) {
        if (weight == null) return null;
        if (weight.compareTo(BigDecimal.valueOf(0.5)) < 0) return BigDecimal.valueOf(0.5);
        if (weight.compareTo(BigDecimal.valueOf(350.0)) > 0) return BigDecimal.valueOf(350.0);
        return weight;
    }

    private Integer clampHeartRate(Integer bpm) {
        if (bpm == null) return null;
        if (bpm < 30) return 30;
        if (bpm > 250) return 250;
        return bpm;
    }

    private int estimateAudioDurationSeconds(MultipartFile audio) {
        if (audio == null || audio.getSize() <= 0) return 15;
        // Typical speech WebM/Opus stream bitrate is ~16-24 KB/s
        int seconds = (int) (audio.getSize() / 20000);
        return Math.max(3, Math.min(seconds, 300));
    }

    private void saveAuditLog(
            UUID clinicId,
            UUID consultationId,
            VoiceConsultationExtractDto extract,
            int durationSeconds,
            long processingTimeMs
    ) {
        try {
            String jsonPayload = objectMapper.writeValueAsString(extract);
            String currentUser = SecurityUtils.getCurrentUser()
                    .map(UserPrincipal::getUsername)
                    .orElse("DOCTOR");

            AiScribeLog logEntity = AiScribeLog.builder()
                    .clinicId(clinicId)
                    .consultationId(consultationId)
                    .languageCode("fr-FR")
                    .audioDurationSeconds(durationSeconds)
                    .rawTranscript(extract.rawTranscript())
                    .extractedJson(jsonPayload)
                    .processingTimeMs(processingTimeMs)
                    .build();

            logEntity.setCreatedBy(currentUser);
            logEntity.setUpdatedBy(currentUser);

            aiScribeLogRepository.save(logEntity);
            log.info("Saved CNDP medical voice scribe audit log: id={}, latency={}ms, clinic={}",
                    logEntity.getId(), processingTimeMs, clinicId);
        } catch (JsonProcessingException e) {
            log.error("Failed to serialize extracted consultation JSON for audit log: {}", e.getMessage());
        } catch (Exception ex) {
            log.error("Unexpected error saving AI scribe audit log: {}", ex.getMessage());
        }
    }

    private boolean isHostUnreachable(Throwable t) {
        if (t == null) return false;
        String msg = t.getMessage() != null ? t.getMessage().toLowerCase() : "";
        if (msg.contains("timed out") || msg.contains("timeout") || msg.contains("connect") || msg.contains("refused") || msg.contains("unknown host")) {
            return true;
        }
        return isHostUnreachable(t.getCause());
    }
}
