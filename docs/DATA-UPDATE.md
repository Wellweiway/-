# 每日公開行情資料更新

## 功能分支更新方式

本專案的每日抓取工作流程是 `.github/workflows/daily.yml`，支援手動觸發（`workflow_dispatch`）。目前 `main` 的排程會繼續更新 `main`，不會自動把資料推進這個功能分支。

若要更新本 PR 的資料快照，請在 GitHub 網頁操作：

1. 開啟 Repository 的 **Actions** 頁面。
2. 左側選擇 **daily-data**。
3. 點選 **Run workflow**。
4. 在 **Branch** 下拉選單選擇 `feature/dark-research-ui`，不要選 `main` 或其他分支。
5. 點選 **Run workflow**，等該次工作完成後確認它顯示的 branch 是 `feature/dark-research-ui`。

GitHub 官方說明：手動執行時可以在 Run workflow 的 Branch 下拉選擇目標分支；workflow_dispatch 的檔案必須存在預設分支，這個 Repository 的 `main` 已有 `daily.yml`。排程事件則只會在預設分支執行，因此功能分支不會因 YAML 中有 `schedule` 就自動定時更新。

- [GitHub：Manually running a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
- [GitHub：Events that trigger workflows（schedule / workflow_dispatch）](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)

## 更新完成後的驗收

開啟該次 Actions run，確認：

- Run 的 branch 是 `feature/dark-research-ui`。
- `Fetch`、`Series`、`Commit` 三個步驟都成功。
- Run 結束後功能分支出現新的 `daily data update` commit。
- `data/status.json` 的 `run_at` 與 `fetch_date` 是這次執行時間，並查看 `failed_count`、`fallback_count`。
- `data/status.json` 的 `datasets` 必須包含 `twse_institutional`，而且 `result` 必須是 `ok` 或 `unchanged`；若缺少這筆，上市三大法人 T86 資料仍未更新，不能因整體 `failed_count=0` 就宣稱所有資料集都成功。
- `data/latest/twse_institutional.json` 必須存在，且 `meta.data_date`、`meta.kept_count` 與 `records` 筆數要合理。T86 使用官方回退查詢，抓取日早於當日報表發布時，可能會使用最近可取得的官方交易日，必須以檔案內的 `data_date` 為準。

## 這個工作流程會改動什麼

- 更新 `data/latest/` 的公開來源快照。
- 更新每日 `data/history/YYYY-MM-DD/` 來源檔。
- 以有效收盤價重建 `data/series/closes.json`；沒有任何有效收盤價的日期資料夾不會佔用 60 日序列欄位。
- 將資料變更 commit 到所選分支。它不會部署 Hosting，也不會呼叫 R2 寫入、Firebase／Firestore 或券商帳戶 API。

本文件撰寫時，功能分支的公開行情快照已同步到 2026-12-21 收盤，最近 44 個有效收盤日、2,261 檔股票；但目前的 `data/status.json` 來自 `main` 的每日工作流，未列出 `twse_institutional`。因此上市個股三大法人資料仍需在功能分支手動執行上述工作流，並通過 T86 驗收後才算補齊。
