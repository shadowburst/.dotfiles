vim.pack.add({
  "https://github.com/nvim-lua/plenary.nvim",
  "https://github.com/NeogitOrg/neogit",
})

require("neogit").setup({
  process_spinner = true,
  disable_hint = true,
  graph_style = "unicode",
  remember_settings = false,
  auto_refresh = false,
  commit_editor = {
    kind = "split",
    show_staged_diff = false,
  },
  integrations = {
    codediff = true,
    snacks = true,
  },
  signs = {
    -- { CLOSED, OPENED }
    section = { "", "" },
    item = { "", "" },
    hunk = { "", "" },
  },
})

Snacks.keymap.set("n", "<leader>gg", "<cmd>Neogit<cr>", { desc = "Open neogit" })

vim.api.nvim_create_autocmd("User", {
  pattern = {
    "NeogitBranchCheckout",
    "NeogitBranchCreated",
    "NeogitBranchDelete",
    "NeogitBranchRename",
    "NeogitBranchReset",
    "NeogitCherryPick",
    "NeogitCommitComplete",
    "NeogitFetchComplete",
    "NeogitMerge",
    "NeogitPullComplete",
    "NeogitPushComplete",
    "NeogitRebase",
    "NeogitReset",
    "NeogitTagCreate",
    "NeogitTagDelete",
  },
  group = vim.api.nvim_create_augroup("neogit.reload_log_auto", { clear = true }),
  callback = function(event)
    local buffername = vim.api.nvim_buf_get_name(event.buf)
    if buffername:match("NeogitLogView$") then
      vim.fn.feedkeys("q", "x")
      vim.schedule(function() require("neogit").action("log", "log_all_branches", { "--graph", "--decorate" })() end)
    end
  end,
})

vim.api.nvim_create_autocmd("FileType", {
  group = vim.api.nvim_create_augroup("neogit.hide_statuscolumn", { clear = true }),
  pattern = { "Neogit*" },
  callback = function() vim.b.snacks_statuscolumn_right = false end,
})

vim.api.nvim_create_autocmd("FileType", {
  group = vim.api.nvim_create_augroup("neogit.reload_log_manual", { clear = true }),
  pattern = { "NeogitLogView" },
  callback = function(event)
    Snacks.keymap.set(
      "n",
      "<c-r>",
      require("neogit.lib.async").void(function()
        require("neogit.popups.fetch.actions").fetch_all_remotes({
          get_arguments = function() return { "--prune" } end,
        })
      end),
      { buffer = event.buf, desc = "Fetch all remotes with prune" }
    )
  end,
})
