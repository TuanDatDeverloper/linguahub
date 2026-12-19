"use strict";
(self.webpackChunk_N_E = self.webpackChunk_N_E || []).push([[9941], {
  99411: function (module, exports, req) {
    (window.__NEXT_P = window.__NEXT_P || []).push(["/my-vocabulary/[id]", function () {
      return req(99412);
    }]);
  },
  99412: function (module, exports, req) {
    req.r(exports);
    req.d(exports, {
      __N_SSP: function () { return isSsp; },
      default: function () { return MyVocabularyDeckPage; }
    });
    var jsx = req(85893);
    var React = req(67294);
    var nextRouter = req(11163);
    var LayoutMod = req(27963);
    var ButtonMod = req(60802);
    var CardMod = req(17738);
    var TypoMod = req(91231);
    var BadgeMod = req(44352);
    var I18nMod = req(95236);
    var NsMod = req(28364);
    var ToastMod = req(1606);
    var AuthMod = req(41503);
    var UserVocabSvc = req(20270);
    var UserVocabHooks = req(40351);
    var Modals = req(46974);
    var isSsp = true;

    function resolveText(obj, locale) {
      if (!obj) return "";
      if (typeof obj === "string") return obj;
      return obj[locale || "vi"] || obj.vi || obj.en || Object.values(obj).find(Boolean) || "";
    }

    function MyVocabularyDeckPage() {
      var router = nextRouter.useRouter();
      var deckId = typeof router.query.id === "string" ? router.query.id : "";
      var locale = router.locale || "vi";
      var t = I18nMod.Z(NsMod.v.LEARNING_VOCABULARY).t;
      var tCommon = I18nMod.Z(NsMod.v.COMMON).t;
      var toast = ToastMod.pm().toast;
      var auth = AuthMod.a();
      var deckHook = UserVocabHooks.xJ(deckId);
      var deck = deckHook.deck;
      var isLoading = deckHook.isLoading;
      var mutateDeck = deckHook.mutate;

      var groupsState = React.useState([]);
      var groups = groupsState[0];
      var setGroups = groupsState[1];

      var selectedGroupState = React.useState(null);
      var selectedGroupId = selectedGroupState[0];
      var setSelectedGroupId = selectedGroupState[1];

      var cardsState = React.useState([]);
      var cards = cardsState[0];
      var setCards = cardsState[1];

      var loadingCardsState = React.useState(false);
      var loadingCards = loadingCardsState[0];
      var setLoadingCards = loadingCardsState[1];

      var deckModalOpen = React.useState(false);
      var groupModalOpen = React.useState(false);
      var editingGroup = React.useState(null);
      var deletingGroup = React.useState(null);
      var cardModalOpen = React.useState(false);
      var editingCard = React.useState(null);
      var deletingCard = React.useState(null);
      var importModalOpen = React.useState(false);
      var busyState = React.useState(false);
      var isBusy = busyState[0];
      var setBusy = busyState[1];

      var loadGroups = React.useCallback(async function () {
        if (!deckId || !auth.isAuthenticated) return;
        try {
          var res = await UserVocabSvc.d.getGroups(deckId);
          var list = res && res.status === "success" && Array.isArray(res.data) ? res.data : [];
          setGroups(list);
          setSelectedGroupId(function (prev) {
            if (prev && list.some(function (g) { return g._id === prev; })) return prev;
            return list.length > 0 ? list[0]._id : null;
          });
        } catch (err) {
          console.error("Failed to load groups:", err);
        }
      }, [deckId, auth.isAuthenticated]);

      var loadCards = React.useCallback(async function (gid) {
        if (!gid || !auth.isAuthenticated) {
          setCards([]);
          return;
        }
        setLoadingCards(true);
        try {
          var res = await UserVocabSvc.d.getCards(gid);
          setCards(res && res.status === "success" && Array.isArray(res.data) ? res.data : []);
        } catch (err) {
          console.error("Failed to load cards:", err);
          setCards([]);
        } finally {
          setLoadingCards(false);
        }
      }, [auth.isAuthenticated]);

      React.useEffect(function () {
        if (deck && Array.isArray(deck.groups)) {
          setGroups(deck.groups);
          setSelectedGroupId(function (prev) {
            if (prev && deck.groups.some(function (g) { return g._id === prev; })) return prev;
            return deck.groups.length > 0 ? deck.groups[0]._id : null;
          });
        } else if (deckId) {
          loadGroups();
        }
      }, [deck, deckId, loadGroups]);

      React.useEffect(function () {
        loadCards(selectedGroupId);
      }, [selectedGroupId, loadCards]);

      var selectedGroup = React.useMemo(function () {
        return groups.find(function (g) { return g._id === selectedGroupId; }) || null;
      }, [groups, selectedGroupId]);

      var playAudio = function (card) {
        var phs = Array.isArray(card.phonetics) ? card.phonetics : [];
        var found = phs.find(function (p) { return p && p.audio; });
        if (!found || !found.audio) return;
        try {
          var audio = new Audio(found.audio);
          audio.volume = 0.9;
          audio.play().catch(function () {});
        } catch (err) {}
      };

      var handleSaveDeck = async function (name, deckLocale) {
        if (!deckId) return;
        setBusy(true);
        try {
          var res = await UserVocabSvc.d.updateDeck(deckId, { name: name, locale: deckLocale });
          if (res && res.status === "success") {
            toast({ title: t("userVocabulary.deckUpdated") || "Updated" });
            deckModalOpen[1](false);
            await mutateDeck();
          }
        } catch (err) {
          toast({ title: tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      var handleTogglePublish = async function () {
        if (!deck) return;
        setBusy(true);
        try {
          var res = deck.status === "published"
            ? await UserVocabSvc.d.unpublishDeck(deck._id)
            : await UserVocabSvc.d.publishDeck(deck._id);
          if (res && res.status === "success") {
            toast({
              title: deck.status === "published"
                ? (t("userVocabulary.deckUnpublished") || "Unpublished")
                : (t("userVocabulary.deckPublished") || "Published")
            });
            await mutateDeck();
          }
        } catch (err) {
          var msg = err && err.response && err.response.data && err.response.data.message;
          toast({ title: msg || tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      var handleSaveGroup = async function (name) {
        if (!deckId) return;
        setBusy(true);
        try {
          var res = editingGroup[0]
            ? await UserVocabSvc.d.updateGroup(editingGroup[0]._id, { name: name })
            : await UserVocabSvc.d.createGroup({ deck_id: deckId, name: name });
          if (res && res.status === "success") {
            groupModalOpen[1](false);
            editingGroup[1](null);
            await loadGroups();
            if (!editingGroup[0] && res.data && res.data._id) setSelectedGroupId(res.data._id);
            await mutateDeck();
          }
        } catch (err) {
          toast({ title: tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      var handleDeleteGroup = async function () {
        var target = deletingGroup[0];
        if (!target) return;
        setBusy(true);
        try {
          var res = await UserVocabSvc.d.deleteGroup(target._id);
          if (res && res.status === "success") {
            deletingGroup[1](null);
            await loadGroups();
            await mutateDeck();
          }
        } catch (err) {
          toast({ title: tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      var handleSaveCard = async function (payload) {
        if (!deckId) return;
        setBusy(true);
        try {
          var current = editingCard[0];
          var gid = selectedGroupId;
          if (!current && !gid) {
            var createdGrp = await UserVocabSvc.d.createGroup({ deck_id: deckId, name: "Default" });
            gid = createdGrp && createdGrp.data ? createdGrp.data._id : null;
            await loadGroups();
            if (gid) setSelectedGroupId(gid);
          }
          var res = current
            ? await UserVocabSvc.d.updateCard(current._id, payload)
            : await UserVocabSvc.d.createCard(Object.assign({}, payload, { deck_id: deckId, group_id: gid }));
          if (res && res.status === "success") {
            cardModalOpen[1](false);
            editingCard[1](null);
            await loadCards(gid);
            await mutateDeck();
          }
        } catch (err) {
          toast({ title: tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      var handleDeleteCard = async function () {
        var target = deletingCard[0];
        if (!target) return;
        setBusy(true);
        try {
          var res = await UserVocabSvc.d.deleteCard(target._id);
          if (res && res.status === "success") {
            deletingCard[1](null);
            await loadCards(selectedGroupId);
            await mutateDeck();
          }
        } catch (err) {
          toast({ title: tCommon("errors.title"), variant: "destructive" });
        } finally {
          setBusy(false);
        }
      };

      if (!auth.isAuthenticated) {
        return jsx.jsx(LayoutMod.L, {
          title: t("userVocabulary.myDecks") || "My Vocabulary",
          noIndex: true,
          children: jsx.jsx("div", {
            className: "container max-w-3xl mx-auto py-12 px-4 text-center space-y-4",
            children: [
              jsx.jsx(TypoMod.Z, { variant: "H20B", children: t("auth.loginRequired") || "Login required" }, "t"),
              jsx.jsx(ButtonMod.zx, {
                variant: "duo-primary",
                onClick: function () { auth.openLoginModal && auth.openLoginModal(); },
                children: t("auth.login") || "Login"
              }, "b")
            ]
          })
        });
      }

      if (isLoading) {
        return jsx.jsx(LayoutMod.L, {
          title: t("userVocabulary.myDecks") || "My Vocabulary",
          noIndex: true,
          children: jsx.jsx("div", {
            className: "container py-16 flex justify-center",
            children: jsx.jsx("div", { className: "animate-spin rounded-full h-8 w-8 border-b-2 border-primary" })
          })
        });
      }

      if (!deck) {
        return jsx.jsx(LayoutMod.L, {
          title: t("errors.deckNotFound") || "Deck not found",
          noIndex: true,
          children: jsx.jsx("div", {
            className: "container max-w-3xl mx-auto py-12 px-4 text-center space-y-4",
            children: [
              jsx.jsx(TypoMod.Z, { variant: "H20B", children: t("errors.deckNotFound") || "Deck not found" }, "t"),
              jsx.jsx(ButtonMod.zx, {
                variant: "duo-outline",
                onClick: function () { router.push("/my-vocabulary"); },
                children: t("flashcard.back") || "Back"
              }, "b")
            ]
          })
        });
      }

      return jsx.jsxs(LayoutMod.L, {
        title: deck.name,
        noIndex: true,
        children: [
          jsx.jsxs("div", {
            className: "container max-w-6xl mx-auto py-6 px-4 space-y-6",
            children: [
              jsx.jsxs("div", {
                className: "flex flex-col sm+:flex-row sm+:items-center sm+:justify-between gap-4",
                children: [
                  jsx.jsxs("div", {
                    className: "space-y-1",
                    children: [
                      jsx.jsx(ButtonMod.zx, {
                        variant: "ghost",
                        size: "sm",
                        onClick: function () { router.push("/my-vocabulary"); },
                        children: "← " + (t("userVocabulary.myDecks") || "My Decks")
                      }),
                      jsx.jsxs("div", {
                        className: "flex items-center gap-2 flex-wrap",
                        children: [
                          jsx.jsx(TypoMod.Z, { variant: "H24B", as: "h1", children: deck.name }),
                          jsx.jsx(BadgeMod.C, {
                            variant: deck.status === "published" ? "duo-success" : "outline",
                            children: deck.status === "published" ? (t("userVocabulary.published") || "Published") : (t("userVocabulary.draft") || "Draft")
                          })
                        ]
                      }),
                      jsx.jsx(TypoMod.Z, {
                        variant: "T14R",
                        className: "text-muted-foreground",
                        children: (deck.total_cards || 0) + " " + (t("deck.cards") || "cards") + " • " + groups.length + " groups"
                      })
                    ]
                  }),
                  jsx.jsxs("div", {
                    className: "flex flex-wrap gap-2",
                    children: [
                      jsx.jsx(ButtonMod.zx, {
                        variant: "duo-outline",
                        size: "duo-sm",
                        onClick: function () { deckModalOpen[1](true); },
                        children: t("userVocabulary.edit") || "Edit"
                      }),
                      jsx.jsx(ButtonMod.zx, {
                        variant: deck.status === "published" ? "duo-outline" : "duo-success",
                        size: "duo-sm",
                        disabled: isBusy,
                        onClick: handleTogglePublish,
                        children: deck.status === "published" ? (t("userVocabulary.unpublish") || "Unpublish") : (t("userVocabulary.publish") || "Publish")
                      }),
                      jsx.jsx(ButtonMod.zx, {
                        variant: "duo-primary",
                        size: "duo-sm",
                        onClick: function () { router.push("/vocabulary/" + deck._id); },
                        children: t("deck.startLearning") || "Study"
                      })
                    ]
                  })
                ]
              }),
              jsx.jsxs(CardMod.Zb, {
                variant: "duo",
                children: [
                  jsx.jsxs(CardMod.aY, {
                    className: "p-4 space-y-4",
                    children: [
                      jsx.jsxs("div", {
                        className: "flex flex-wrap items-center justify-between gap-2",
                        children: [
                          jsx.jsx(TypoMod.Z, { variant: "H16B", children: t("userVocabulary.groups") || "Groups" }),
                          jsx.jsx(ButtonMod.zx, {
                            variant: "duo-outline",
                            size: "duo-sm",
                            onClick: function () { editingGroup[1](null); groupModalOpen[1](true); },
                            children: "+ " + (t("userVocabulary.createGroup") || "Add Group")
                          })
                        ]
                      }),
                      groups.length === 0
                        ? jsx.jsx(TypoMod.Z, {
                          variant: "T14R",
                          className: "text-muted-foreground",
                          children: t("userVocabulary.noGroups") || "Create a group to start adding cards."
                        })
                        : jsx.jsx("div", {
                          className: "flex flex-wrap gap-2",
                          children: groups.map(function (g) {
                            var active = g._id === selectedGroupId;
                            return jsx.jsxs("div", {
                              className: "flex items-center gap-1",
                              children: [
                                jsx.jsx(ButtonMod.zx, {
                                  variant: active ? "duo-primary" : "duo-outline",
                                  size: "duo-sm",
                                  onClick: function () { setSelectedGroupId(g._id); },
                                  children: g.name + " (" + (g.total_cards || 0) + ")"
                                }),
                                active && jsx.jsx(ButtonMod.zx, {
                                  variant: "ghost",
                                  size: "sm",
                                  onClick: function () { editingGroup[1](g); groupModalOpen[1](true); },
                                  children: "✎"
                                }),
                                active && jsx.jsx(ButtonMod.zx, {
                                  variant: "ghost",
                                  size: "sm",
                                  className: "text-destructive",
                                  onClick: function () { deletingGroup[1](g); },
                                  children: "×"
                                })
                              ]
                            }, g._id);
                          })
                        })
                    ]
                  })
                ]
              }),
              jsx.jsxs(CardMod.Zb, {
                variant: "duo",
                children: [
                  jsx.jsxs(CardMod.aY, {
                    className: "p-4 space-y-4",
                    children: [
                      jsx.jsxs("div", {
                        className: "flex flex-wrap items-center justify-between gap-2",
                        children: [
                          jsx.jsx(TypoMod.Z, {
                            variant: "H16B",
                            children: selectedGroup ? selectedGroup.name : (t("deck.cards") || "Cards")
                          }),
                          jsx.jsxs("div", {
                            className: "flex gap-2",
                            children: [
                              jsx.jsx(ButtonMod.zx, {
                                variant: "duo-outline",
                                size: "duo-sm",
                                onClick: function () { importModalOpen[1](true); },
                                children: t("userVocabulary.importCards") || "Import"
                              }),
                              jsx.jsx(ButtonMod.zx, {
                                variant: "duo-primary",
                                size: "duo-sm",
                                onClick: function () { editingCard[1](null); cardModalOpen[1](true); },
                                children: "+ " + (t("userVocabulary.addCard") || "Add Card")
                              })
                            ]
                          })
                        ]
                      }),
                      loadingCards
                        ? jsx.jsx("div", {
                          className: "py-8 flex justify-center",
                          children: jsx.jsx("div", { className: "animate-spin rounded-full h-6 w-6 border-b-2 border-primary" })
                        })
                        : cards.length === 0
                          ? jsx.jsx("div", {
                            className: "py-10 text-center text-muted-foreground",
                            children: t("userVocabulary.noCards") || "No cards in this group yet."
                          })
                          : jsx.jsx("div", {
                            className: "grid grid-cols-1 tablet:grid-cols-2 sm+:grid-cols-3 gap-3",
                            children: cards.map(function (c) {
                              var trans = resolveText(c.translation, deck.locale || locale);
                              var expl = resolveText(c.explanation, deck.locale || locale);
                              var exEn = c.example && c.example.en ? c.example.en : "";
                              var phText = Array.isArray(c.phonetics) && c.phonetics[0] ? c.phonetics[0].text : "";
                              var hasAudio = Array.isArray(c.phonetics) && c.phonetics.some(function (p) { return p && p.audio; });
                              return jsx.jsx(CardMod.Zb, {
                                variant: "duo",
                                children: jsx.jsxs(CardMod.aY, {
                                  className: "p-4 space-y-2",
                                  children: [
                                    jsx.jsxs("div", {
                                      className: "flex items-start justify-between gap-2",
                                      children: [
                                        jsx.jsxs("div", {
                                          children: [
                                            jsx.jsx(TypoMod.Z, { variant: "H16B", className: "text-primary", children: c.word }),
                                            phText && jsx.jsx(TypoMod.Z, { variant: "T12R", className: "text-muted-foreground font-mono", children: phText })
                                          ]
                                        }),
                                        jsx.jsxs("div", {
                                          className: "flex gap-1",
                                          children: [
                                            hasAudio && jsx.jsx(ButtonMod.zx, { variant: "ghost", size: "sm", onClick: function () { playAudio(c); }, children: "🔊" }),
                                            jsx.jsx(ButtonMod.zx, { variant: "ghost", size: "sm", onClick: function () { editingCard[1](c); cardModalOpen[1](true); }, children: "✎" }),
                                            jsx.jsx(ButtonMod.zx, { variant: "ghost", size: "sm", className: "text-destructive", onClick: function () { deletingCard[1](c); }, children: "×" })
                                          ]
                                        })
                                      ]
                                    }),
                                    c.type && jsx.jsx(BadgeMod.C, { variant: "outline", children: c.type }),
                                    trans && jsx.jsx(TypoMod.Z, { variant: "T14R", className: "font-semibold", children: trans }),
                                    expl && expl !== trans && jsx.jsx(TypoMod.Z, { variant: "T12R", className: "text-muted-foreground", children: expl }),
                                    exEn && jsx.jsx(TypoMod.Z, { variant: "T12R", className: "italic text-foreground/80", children: exEn })
                                  ]
                                })
                              }, c._id);
                            })
                          })
                    ]
                  })
                ]
              })
            ]
          }),
          jsx.jsx(Modals.Ui, {
            open: deckModalOpen[0],
            onOpenChange: deckModalOpen[1],
            deckName: deck.name,
            deckLocale: deck.locale,
            onSave: handleSaveDeck,
            isSaving: isBusy,
            isCreateMode: false
          }),
          jsx.jsx(Modals.zP, {
            open: groupModalOpen[0],
            onOpenChange: function (v) { groupModalOpen[1](v); if (!v) editingGroup[1](null); },
            group: editingGroup[0],
            onSave: handleSaveGroup,
            isSaving: isBusy
          }),
          jsx.jsx(Modals.xn, {
            open: Boolean(deletingGroup[0]),
            onOpenChange: function (v) { if (!v) deletingGroup[1](null); },
            group: deletingGroup[0],
            onDelete: handleDeleteGroup,
            isDeleting: isBusy
          }),
          jsx.jsx(Modals.AY, {
            open: cardModalOpen[0],
            onOpenChange: function (v) { cardModalOpen[1](v); if (!v) editingCard[1](null); },
            card: editingCard[0],
            onSave: handleSaveCard,
            isSaving: isBusy,
            deckLocale: deck.locale || locale
          }),
          jsx.jsx(Modals.L1, {
            open: Boolean(deletingCard[0]),
            onOpenChange: function (v) { if (!v) deletingCard[1](null); },
            card: deletingCard[0],
            onDelete: handleDeleteCard,
            isDeleting: isBusy
          }),
          jsx.jsx(Modals.jB, {
            open: importModalOpen[0],
            onOpenChange: importModalOpen[1],
            deckId: deck._id,
            deckLocale: deck.locale || locale,
            groups: groups,
            defaultGroupId: selectedGroupId || undefined,
            onImported: async function () {
              await loadGroups();
              await loadCards(selectedGroupId);
              await mutateDeck();
            }
          })
        ]
      });
    }
  }
}, function (req) {
  req.O(0, [5374, 2355, 9178, 2660, 9460, 470, 9951, 3480, 8506, 9009, 7963, 7868, 9103, 8874, 8433, 7468, 2189, 6974, 9774, 2888, 179], function () {
    return req(req.s = 99411);
  });
  _N_E = req.O();
}]);
