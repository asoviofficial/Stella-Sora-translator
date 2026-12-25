# ステラソラ翻訳Bot

Stella Sora公式Xアカウント（@StellaSoraEN / @StellaSoraKR）の投稿リンクを
Discordで日本語に翻訳して返信する、非公式の個人用Botです。

- 巡遊者名などの固有名詞は、翻訳前にプレースホルダで保護して
  日本語版の正式表記に固定します（辞書は `names-data.js`）。
- 画像は最大4枚まで添付表示、動画は添付ファイル（25MB超はリンク）で出します。
- 原文の日時表記はDiscordタイムスタンプに変換するので、
  見る人のタイムゾーンで表示されます。
- 同じ投稿は二重に翻訳しません（Embedのフッターと元URLで判定）。

## 対象範囲

- **Xの投稿リンクだけ**が対象です。
  YouTube動画のタイトル・概要欄は翻訳しません。
- 日本語公式（@StellaSoraJP）の投稿は翻訳しません。
- 中国語投稿も辞書（中国語名→日本語名）は入っていますが、
  自動翻訳の対象アカウントはデフォルトではEN/KR公式だけです。
  中国語名はWikiの `cn_name`（大陸版表記）由来なので、
  繁体字表記の投稿とは合わない場合があります。

## セットアップ

### 1. Discordアプリを作る

1. [Discord Developer Portal](https://discord.com/developers/applications) で
   新しいアプリケーションを作り、名前を「ステラソラ翻訳」にする。
2. BotページでBotを作成し、**Message Content Intent をON**にする
   （これがOFFだとチャンネルの投稿リンクを読めません）。
3. Botトークンを控える（後でGitHub Secretsに入れます。
   チャットやファイルには貼らないでください）。
4. OAuth2のURL Generatorで `bot` スコープを選び、
   権限は「チャンネルを見る」「メッセージを送信」「埋め込みリンク」
   「ファイルを添付」「メッセージ履歴を読む」を付けて、サーバーに招待する。

### 2. GitHubに置く（自動翻訳ポーリング）

1. 新しいリポジトリを作り、このフォルダの中身をそのままアップロードする
   （`.github/workflows/` も含める。隠しフォルダなのでアップロード漏れに注意）。
2. リポジトリの Settings → Secrets and variables → Actions に
   `DISCORD_TOKEN` を登録する。
   任意で `CHANNEL_IDS`（監視チャンネルIDをカンマ区切り。
   未設定ならBotが見える全テキストチャンネルが対象）も登録できる。
3. Actionsタブで `discord-translate` ワークフローを手動実行（Run workflow）して、
   エラーなく終わることを確認する。以後は5分ごとのcronで自動実行されます
   （GitHub Actionsのcronは遅れることがあります）。
4. サーバーにEN/KR公式投稿のリンクを貼って、翻訳が返ってくるか確認する。

対象アカウントは `.github/workflows/translate.yml` の `ONLY_HANDLES` で変更できます
（デフォルト `StellaSoraEN,StellaSoraKR`、`*` で全アカウント）。

### 3. アプリコマンド（任意・即時翻訳）

スラッシュコマンド `/translate` と、メッセージ右クリック（長押し）の
「日本語に翻訳」を使いたい場合だけ設定します。

1. このリポジトリをVercelにデプロイし、環境変数 `DISCORD_PUBLIC_KEY`
   （Developer PortalのGeneral InformationにあるPublic Key）を設定する。
2. Developer PortalのInteractions Endpoint URLに
   `https://<project>.vercel.app/api/interactions` を設定する。
3. GitHub Actionsの `register-commands` ワークフローを手動実行し、
   入力欄にApplication IDを入れてコマンドを登録する（1回だけ）。

## 辞書の更新

巡遊者が増えたら、辞書を再生成して差し替えます。

```sh
node build-names.mjs
```

Miraheze Stella Sora Wikiのキャラページ（巡遊者カテゴリ）と
用語ページから `names-data.js` を作り直します。
NPCはWiki側に日本語名データがほぼ無いため、ほとんど入りません。
用語はWikiのLanguageTableで日韓中英が確認できるものだけ入れています
（Disc、Ascension、所属ギルド名などは未収録）。

機械翻訳の誤訳が目立ったら、`worker.js` の `GLOSSARY` に
「誤訳 → 正しい表記」の置換を足してください。

## 注意

- EN公式投稿の日時は、タイムゾーン表記が無い場合UTCとして解釈します
  （流用元の設定のまま）。実際のEN投稿の表記と合っているか、
  最初の何件かで確認してください。KR公式はKSTとして解釈します。
- 翻訳は機械翻訳です。固有名詞は保護しますが、文の主語などが
  ずれることがあります。
- 非公式Botです。Yostarとは関係ありません。
