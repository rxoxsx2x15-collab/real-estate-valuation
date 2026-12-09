/*
 * detail-form.js — 詳細査定フォームの送信モジュール（R-6）
 *
 * 役割分担:
 * - 画面描画と入力の収集は app.js 側（openDetailForm / submitDetailForm）。
 * - 本モジュールは「検証（validate）」「リードデータの組み立て（buildLead）」
 *   「送信（submit）」だけを担い、送信先の差し替えはここだけで完結する。
 *
 * 公開フェーズでの実送信:
 * - config.endpoint に送信先（Cloudflare Pages Functions 等）の URL を設定すると、
 *   submit() は fetch で JSON を POST する。送信先で rakuuru201@gmail.com 宛に
 *   メール通知する想定。endpoint が null の間はスタブ動作（送信せず成功を返す）。
 * - 計測は app.js 側の trackEvent（detail_form_start / detail_form_submit）が担う。
 *   Google広告のコンバージョンには登録しない（仕様 §2.7 と同じ線引き）。
 *
 * ブラウザ（script タグ）では グローバル DetailLead として公開、
 * Node では module.exports で公開する。ビルド工程・外部依存なし。
 */
(function (root) {
  "use strict";

  var DetailLead = {
    // 仮置き設定。responseBusinessDays（サンクス画面の「◯営業日以内」）は公開前に確定する。
    config: {
      endpoint: null, // 公開フェーズで送信先 URL を設定する（null = スタブ）
      responseBusinessDays: 2, // 仮置き
      consentTextVersion: "detail-consent-v1-proto"
    },

    /* 入力値の検証。values は app.js がフォームから集めた素の値。
       戻り値: { ok: boolean, errors: [{ field, message }] }（field はフォーム要素の id） */
    validate: function (values) {
      var errors = [];
      function blank(v) { return v === undefined || v === null || String(v).trim() === ""; }

      if (blank(values.city)) errors.push({ field: "d-city", message: "市区町村を入力してください" });
      if (blank(values.town)) errors.push({ field: "d-town", message: "町名を入力してください" });
      if (blank(values.banchi)) errors.push({ field: "d-banchi", message: "番地を入力してください" });

      if (blank(values.name)) errors.push({ field: "d-name", message: "お名前を入力してください" });

      if (blank(values.tel)) {
        errors.push({ field: "d-tel", message: "電話番号を入力してください" });
      } else {
        var digits = String(values.tel).replace(/[-\s]/g, "");
        if (!/^0\d{9,10}$/.test(digits)) {
          errors.push({ field: "d-tel", message: "電話番号の形式をご確認ください（市外局番から、ハイフンありでも構いません）" });
        }
      }

      if (!blank(values.email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(values.email).trim())) {
        errors.push({ field: "d-email", message: "メールアドレスの形式をご確認ください" });
      }

      // 連絡への同意がない場合は送信不可（詳細査定は連絡を前提とするため必須）
      if (values.consent !== true) {
        errors.push({ field: "d-consent", message: "ご連絡への同意にチェックを入れてください" });
      }

      return { ok: errors.length === 0, errors: errors };
    },

    /* リードデータの組み立て。
       context: { assessmentId, propertyType, parameterVersion, carried }
       carried は簡易査定の入力（種別・面積・築年・階数など）の引き継ぎ表示用データ。
       lead_id は査定記録と紐づくよう assessment_id を必ず含める。 */
    buildLead: function (values, context, now) {
      var t = now || new Date();
      var stamp = t.getTime().toString(36).toUpperCase();
      var rand = Math.floor(Math.random() * 1679616).toString(36).toUpperCase();
      while (rand.length < 4) rand = "0" + rand;
      function trim(v) { return v === undefined || v === null ? "" : String(v).trim(); }
      return {
        lead_id: "L-" + stamp + "-" + rand,
        assessment_id: context.assessmentId || null,
        property_type: context.propertyType,
        parameter_version: context.parameterVersion || null,
        submitted_at: t.toISOString(),
        address: {
          city: trim(values.city),
          town: trim(values.town),
          banchi: trim(values.banchi),
          building: trim(values.building),
          room: trim(values.room)
        },
        property: {
          carried: context.carried || {},
          layout: trim(values.layout),
          remarks: trim(values.remarks)
        },
        contact: {
          name: trim(values.name),
          tel: trim(values.tel),
          email: trim(values.email),
          contactTime: trim(values.contactTime)
        },
        consent: {
          agreed: values.consent === true,
          text_version: DetailLead.config.consentTextVersion
        }
      };
    },

    /* 送信（差し替えポイント）。
       - endpoint 未設定（プロトタイプ）: 送信せず { ok: true, mode: "stub" } を返す。
       - endpoint 設定時（公開フェーズ）: fetch で JSON を POST する。 */
    submit: function (lead) {
      var endpoint = DetailLead.config.endpoint;
      if (!endpoint) {
        if (typeof console !== "undefined") console.log("[DetailLead stub] would send:", lead.lead_id);
        return Promise.resolve({ ok: true, mode: "stub", lead_id: lead.lead_id });
      }
      return fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(lead)
      }).then(function (res) {
        return { ok: res.ok, mode: "endpoint", status: res.status, lead_id: lead.lead_id };
      });
    }
  };

  root.DetailLead = DetailLead;
  if (typeof module !== "undefined" && module.exports) module.exports = DetailLead;
})(typeof window !== "undefined" ? window : globalThis);
